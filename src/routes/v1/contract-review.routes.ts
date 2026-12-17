import { Router, type Request } from "express";
import { z } from "zod";
import { ContractStatus, PaymentGateway } from "@prisma/client";
import { db } from "../../lib/db";
import { asyncHandler } from "../../middleware/error";
import { contractData, documentInclude } from "../../lib/contracts/document";
import { generateContractPdfBuffer, paymentSummary } from "../../lib/contracts/pdf-generator";
import { websiteUrl } from "../../config/website-url";
import { createPaymentLink } from "../../lib/payments/gateway";
import { reconcilePendingRazorpayPayment } from "../../lib/payments/reconcile";
import { ApiError } from "../../lib/api-error";
import {
  dispatchEmailAfterResponse,
  getEmailConfig,
} from "../../lib/email/dispatch";
import { parseSingleMultipartUpload } from "../../lib/http/multipart";
import {
  buildVaultKey,
  deleteVaultObject,
  getVaultObject,
  putVaultObject,
  VAULT_MAX_FILE_BYTES,
} from "../../lib/storage/vault";

export const contractReviewRouter = Router();
contractReviewRouter.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
const signable: ContractStatus[] = ["SENT", "SENT_FOR_SIGNATURE", "VIEWED"];

async function loadContract(token: string) {
  const contract = await db.contract.findUnique({
    where: { signToken: token },
    include: documentInclude,
  });
  if (!contract || contract.status === "DRAFT")
    throw new ApiError(404, "Contract link not found.");
  if (
    contract.status === "EXPIRED" ||
    (signable.includes(contract.status) &&
      contract.expiresAt &&
      contract.expiresAt <= new Date())
  ) {
    throw new ApiError(410, "This contract link has expired.");
  }
  return contract;
}

contractReviewRouter.get(
  "/:token",
  asyncHandler(async (req, res) => {
    const c = await loadContract(req.params.token);
    if (c.status === "SENT" || c.status === "SENT_FOR_SIGNATURE") {
      const change = await db.contract.updateMany({
        where: { id: c.id, status: c.status },
        data: { status: "VIEWED" },
      });
      if (change.count) c.status = "VIEWED";
    }
    const details = contractData(c);
    const paymentWhere = details.paymentRequestId
      ? { id: details.paymentRequestId }
      : c.projectId
        ? { projectId: c.projectId }
        : c.partnerProjectId
          ? { partnerProjectId: c.partnerProjectId }
          : null;

    let linkedPayment = paymentWhere && db.paymentRequest?.findFirst
      ? await db.paymentRequest.findFirst({
          where: paymentWhere,
          orderBy: { createdAt: "desc" },
          include: { invoice: { select: { id: true, invoiceNumber: true } } },
        })
      : null;

    if (linkedPayment && linkedPayment.status === "PENDING") {
      try {
        const reconciled = await reconcilePendingRazorpayPayment(linkedPayment);
        if (reconciled && paymentWhere) {
          linkedPayment =
            (await db.paymentRequest.findFirst({
              where: paymentWhere,
              orderBy: { createdAt: "desc" },
              include: { invoice: { select: { id: true, invoiceNumber: true } } },
            })) || linkedPayment;
        }
      } catch {
        // Non-blocking passive reconciliation on contract view
      }
    }

    res.json({
      success: true,
      data: {
        id: c.id,
        signToken: c.signToken,
        status: c.status,
        templateUsed: c.templateUsed,
        pdfUrl: `/api/contracts/${encodeURIComponent(req.params.token)}/pdf`,
        signedPdfUrl: c.signedPdfVaultKey
          ? `/api/contracts/${encodeURIComponent(req.params.token)}/signed`
          : c.signedPdfUrl,
        sentAt: c.sentAt,
        signedAt: c.signedAt,
        signerName: c.signerName,
        signerEmail: c.signerEmail,
        signatureMethod: c.signatureMethod,
        expiresAt: c.expiresAt,
        createdAt: c.createdAt,
        paymentTerms: paymentSummary(details),
        paymentRequest: linkedPayment
          ? {
              id: linkedPayment.id,
              token: linkedPayment.token,
              label: linkedPayment.label,
              amount: linkedPayment.amount,
              currency: linkedPayment.currency,
              status: linkedPayment.status,
              gateway: linkedPayment.gateway,
              paidAt: linkedPayment.paidAt,
              gatewayPaymentId: linkedPayment.gatewayPaymentId,
              gatewayLinkUrl: linkedPayment.gatewayLinkUrl,
              payUrl: `/pay/${encodeURIComponent(linkedPayment.token)}`,
              invoice: linkedPayment.invoice
                ? {
                    id: linkedPayment.invoice.id,
                    invoiceNumber: linkedPayment.invoice.invoiceNumber,
                    pdfUrl: `/api/v1/public/invoices/${linkedPayment.invoice.id}/pdf?token=${encodeURIComponent(linkedPayment.token)}`,
                  }
                : null,
            }
          : null,
        client: {
          fullName: details.clientName,
          companyName: details.clientCompany,
          email: details.clientEmail,
          phone: details.clientPhone,
          gstNumber: details.clientGst,
        },
        project: {
          id: c.projectId || c.partnerProjectId,
          title: details.projectTitle,
          serviceType: details.serviceType,
          quotedAmount: details.amount,
          currency: details.currency,
          description: details.scope,
          startDate: details.startDate,
          dueDate: details.dueDate,
        },
      },
    });
  }),
);

contractReviewRouter.get(
  "/:token/pdf",
  asyncHandler(async (req, res) => {
    const c = await loadContract(req.params.token);
    res.redirect(
      307,
      `/api/v1/public/contracts/${encodeURIComponent(c.id)}/pdf?token=${encodeURIComponent(req.params.token)}`,
    );
  }),
);

contractReviewRouter.get(
  "/:token/signed",
  asyncHandler(async (req, res) => {
    const c = await loadContract(req.params.token);
    const file =
      c.signedPdfVaultKey && (await getVaultObject(c.signedPdfVaultKey));
    if (!file) throw new ApiError(404, "Signed copy not found.");
    res
      .set("Content-Disposition", "attachment")
      .type(file.contentType)
      .send(Buffer.from(file.body));
  }),
);

const signerSchema = z.object({
  signerName: z.string().trim().min(1).max(160),
  signerEmail: z.string().email().max(254),
  termsAccepted: z.literal(true),
});

async function executeContract(req: Request, upload: boolean) {
  const contract = await loadContract(req.params.token);
  if (!signable.includes(contract.status))
    throw new ApiError(
      409,
      "This contract is no longer available for signature.",
    );
  const details = contractData(contract);
  let key: string | undefined;
  let signedPdf: Buffer | undefined;
  let signerName: string;
  let signerEmail: string;
  if (upload) {
    const file = await parseSingleMultipartUpload(req, {
      maxBytes: VAULT_MAX_FILE_BYTES + 65536,
    });
    const bytes = file.buffer;
    if (bytes.length > VAULT_MAX_FILE_BYTES)
      throw new ApiError(413, "Maximum file size is 5 MB.");
    const mime =
      bytes.subarray(0, 5).toString() === "%PDF-"
        ? "application/pdf"
        : bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
          ? "image/png"
          : bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
            ? "image/jpeg"
            : null;
    if (!mime) throw new ApiError(400, "Please upload a PDF, PNG or JPEG.");
    signerName = z
      .string()
      .trim()
      .min(1)
      .max(160)
      .parse(
        file.fields.signerName || details.clientName,
      );
    signerEmail = details.clientEmail;
    key = buildVaultKey("contracts", contract.id, mime);
    await putVaultObject({ key, body: bytes, contentType: mime });
  } else {
    ({ signerName, signerEmail } = signerSchema.parse(req.body));
  }
  const signedAt = new Date();
  const contractNumber = details.contractNumber;
  // Only create an executed PDF for our own structured agreements. Never
  // substitute a new template for a pre-existing custom or uploaded original.
  if (!upload && contract.documentData) {
    signedPdf = await generateContractPdfBuffer({ ...details, signerName, signedAt: signedAt.toISOString() });
    key = buildVaultKey("contracts", contract.id, "application/pdf");
    await putVaultObject({ key, body: signedPdf, contentType: "application/pdf", originalName: contractNumber + "-signed.pdf" });
  }
  const currency = details.currency;
  const amount = details.advanceAmount ?? 0;
  const advance = await db
    .$transaction(async (tx) => {
      const claim = await tx.contract.updateMany({
        where: {
          id: contract.id,
          signToken: req.params.token,
          status: { in: signable },
          OR: [{ expiresAt: null }, { expiresAt: { gt: signedAt } }],
        },
        data: {
          status: "SIGNED",
          signerName,
          signerEmail,
          signedAt,
          signatureMethod: upload ? "UPLOAD_SIGNED_COPY" : "E_SIGN_PROVIDER",
          signedPdfVaultKey: key,
          signedPdfUrl: `/api/contracts/${encodeURIComponent(req.params.token)}/${key ? "signed" : "pdf"}`,
        },
      });
      if (!claim.count)
        throw new ApiError(
          409,
          "Contract is no longer available for signature.",
        );
      if (contract.projectId)
        await tx.project.update({
          where: { id: contract.projectId },
          data: { status: "CONTRACT_SIGNED" },
        });
      if (contract.partnerProjectId)
        await tx.partnerProject.update({
          where: { id: contract.partnerProjectId },
          data: { status: "CONTRACT_SIGNED" },
        });
      if (contract.project?.clientId)
        await tx.client.update({
          where: { id: contract.project.clientId },
          data: { status: "ACTIVE" },
        });
      await tx.auditLog.create({
        data: {
          action: "CONTRACT_SIGNED",
          resource: "Contract",
          details: {
            contractId: contract.id,
            signerName,
            method: upload ? "UPLOAD_SIGNED_COPY" : "E_SIGN_PROVIDER",
          },
        },
      });
      const scope = contract.projectId
        ? { projectId: contract.projectId }
        : contract.partnerProjectId
          ? { partnerProjectId: contract.partnerProjectId }
          : null;
      if (
        !scope ||
        amount <= 0 ||
        (await tx.paymentRequest.findFirst({
          where: scope,
          select: { id: true },
        }))
      )
        return null;
      return tx.paymentRequest.create({
        data: {
          ...scope,
          amount,
          currency,
          label: "Project Kickoff Advance",
          expiresAt: new Date(signedAt.getTime() + 7 * 86400000),
          gateway:
            currency === "INR"
              ? PaymentGateway.RAZORPAY
              : PaymentGateway.STRIPE,
        },
      });
    })
    .catch(async (error) => {
      if (key && error instanceof ApiError) await deleteVaultObject(key);
      throw error;
    });
  if (advance) {
    const link = await createPaymentLink(
      {
        token: advance.token,
        label: advance.label,
        amount,
        currency,
        expiresAt: advance.expiresAt,
        client: {
          name: signerName,
          email:
            contract.project?.client?.email ||
            contract.partnerProject?.clientEmail ||
            signerEmail,
        },
        projectTitle: details.projectTitle,
      },
      advance.gateway,
    );
    await db.paymentRequest.update({
      where: { id: advance.id },
      data: {
        gatewayLinkId: link.gatewayLinkId,
        gatewayLinkUrl: link.gatewayLinkUrl,
      },
    });
  }
  if (advance && signerEmail)
    dispatchEmailAfterResponse({
      to: signerEmail,
      templateKey: "PAYMENT_REQUEST",
      type: "PAYMENT_REQUEST",
      variables: {
        name: signerName,
        clientName: signerName,
        projectTitle: details.projectTitle,
        invoiceNumber: contractNumber,
        amount: amount.toLocaleString("en-IN"),
        currency,
        milestoneName: advance.label,
        dueDate: advance.expiresAt.toLocaleDateString("en-IN"),
        paymentLink: `${websiteUrl(req.hostname)}/pay/${advance.token}`,
      },
    });
  const formattedSignedDate = signedAt.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  // A signer can enter another address. Only the client on file receives the PDF.
  if (details.clientEmail)
    dispatchEmailAfterResponse({
      to: details.clientEmail,
      templateKey: "CONTRACT_SIGNED",
      attachments: signedPdf ? [{
        filename: contractNumber + "-signed.pdf",
        contentBase64: signedPdf.toString("base64"),
        contentType: "application/pdf",
      }] : undefined,
      type: "CONTRACT_SIGNED",
      clientId: contract.project?.clientId || undefined,
      projectId: contract.projectId || undefined,
      variables: {
        clientName: signerName,
        name: signerName,
        projectTitle: details.projectTitle,
        contractNumber,
        referenceId: contractNumber,
        signerName,
        signedAt: formattedSignedDate,
        amount: details.amount.toLocaleString("en-IN"),
        currency,
      },
    });

  // 6. Alert Axivon team inbox about contract execution
  const internalEmail =
    getEmailConfig().internalNotificationEmail || "info@axivontech.in";
  dispatchEmailAfterResponse({
    to: internalEmail,
    templateKey: "CONTRACT_SIGNED",
    type: "CONTRACT_SIGNED",
    clientId: contract.project?.clientId || undefined,
    projectId: contract.projectId || undefined,
    variables: {
      clientName: `Team Alert (${signerName} - ${contract.project?.client?.companyName || contract.partnerProject?.companyName || "Client"})`,
      name: "Axivon Executive Team",
      projectTitle: details.projectTitle,
      contractNumber,
      referenceId: contractNumber,
      signerName: `${signerName} (${signerEmail})`,
      signedAt: formattedSignedDate,
      amount: details.amount.toLocaleString("en-IN"),
      currency,
    },
  });
}

contractReviewRouter.post(
  "/:token",
  asyncHandler(async (req, res) => {
    await executeContract(req, false);
    res.json({ success: true, message: "Contract signed." });
  }),
);
contractReviewRouter.post(
  "/:token/upload",
  asyncHandler(async (req, res) => {
    await executeContract(req, true);
    res.json({ success: true, message: "Signed copy received." });
  }),
);
