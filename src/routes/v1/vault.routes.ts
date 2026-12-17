import express, { Router, Request, Response } from "express";
import { z } from "zod";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth } from "../../middleware/auth";
import { normalizeRole } from "../../lib/auth/roles";
import { contractPaper, documentInclude } from "../../lib/contracts/document";
import { generateInvoicePdfBuffer } from "../../lib/pdf";
import {
  ALLOWED_VAULT_MIME_TYPES,
  VAULT_MAX_FILE_BYTES,
  buildVaultKey,
  decodeBase64DataUrl,
  getVaultAccessUrl,
  getVaultObject,
  normalizeVaultMimeType,
  putVaultObject,
  sanitizeVaultKey,
} from "../../lib/storage/vault";

export const vaultRouter = Router();

const ADMIN_ROLES = new Set(["ADMIN", "EXECUTIVE", "FOUNDER", "CO_FOUNDER"]);
const TEAM_ADMIN_ROLES = new Set([
  "ADMIN",
  "EXECUTIVE",
  "FOUNDER",
  "CO_FOUNDER",
  "DEPARTMENT_MANAGER",
  "MANAGER",
  "FINANCE",
]);
const BROKER_ROLES = new Set(["BROKER", "BUSINESS_PARTNER"]);

function isAdminUser(req: Request): boolean {
  const role = normalizeRole(req.user?.role || "");
  return ADMIN_ROLES.has(role);
}

function isTeamOrAdminUser(req: Request): boolean {
  const role = normalizeRole(req.user?.role || "");
  return TEAM_ADMIN_ROLES.has(role);
}

function isBrokerUser(req: Request): boolean {
  const role = normalizeRole(req.user?.role || "");
  return BROKER_ROLES.has(role);
}

async function resolveBrokerProfileForUser(userId: string) {
  return db.brokerProfile.findUnique({
    where: { userId },
    select: { id: true, userId: true },
  });
}

async function assertContractAccess(contractId: string, req: Request) {
  const contract = await db.contract.findUnique({
    where: { id: contractId },
    include: documentInclude,
  });

  if (!contract) {
    throw new ApiError(404, "Contract not found.");
  }

  if (isTeamOrAdminUser(req)) {
    return contract;
  }

  const userId = req.user?.id;
  const userEmail = (req.user?.email || "").toLowerCase();

  const isLinkedClient =
    Boolean(userId && contract.project?.clientUserId === userId) ||
    Boolean(userId && contract.project?.client?.userId === userId) ||
    Boolean(userEmail && contract.project?.client?.email?.toLowerCase() === userEmail) ||
    Boolean(userEmail && contract.signerEmail?.toLowerCase() === userEmail);

  const isLinkedBroker =
    Boolean(userId && contract.project?.brokerProfile?.userId === userId) ||
    Boolean(userId && contract.partnerProject?.brokerProfile?.userId === userId);

  if (!isLinkedClient && !isLinkedBroker) {
    throw new ApiError(403, "Forbidden: You do not have permission to access this contract.");
  }

  return contract;
}

async function assertInvoiceAccess(invoiceId: string, req: Request) {
  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      paymentRequest: {
        include: {
          project: {
            include: {
              client: { select: { userId: true, email: true, fullName: true, companyName: true, phone: true } },
              brokerProfile: { select: { userId: true } },
            },
          },
          partnerProject: {
            include: {
              brokerProfile: { select: { userId: true } },
            },
          },
        },
      },
    },
  });

  if (!invoice || !invoice.paymentRequest) {
    throw new ApiError(404, "Invoice not found.");
  }

  if (isTeamOrAdminUser(req)) {
    return invoice;
  }

  const pr = invoice.paymentRequest;
  const userId = req.user?.id;
  const userEmail = (req.user?.email || "").toLowerCase();

  const isLinkedClient =
    Boolean(userId && pr.project?.clientUserId === userId) ||
    Boolean(userId && pr.project?.client?.userId === userId) ||
    Boolean(userEmail && pr.project?.client?.email?.toLowerCase() === userEmail) ||
    Boolean(userEmail && pr.partnerProject?.clientEmail?.toLowerCase() === userEmail);

  const isLinkedBroker =
    Boolean(userId && pr.project?.brokerProfile?.userId === userId) ||
    Boolean(userId && pr.partnerProject?.brokerProfile?.userId === userId);

  if (!isLinkedClient && !isLinkedBroker) {
    throw new ApiError(403, "Forbidden: You do not have permission to access this invoice.");
  }

  return invoice;
}

async function assertVaultKeyReadAccess(key: string, req: Request): Promise<void> {
  if (isAdminUser(req)) {
    return;
  }

  const segments = key.split("/");
  const userId = req.user?.id;
  if (!userId) {
    throw new ApiError(401, "Authentication required.");
  }

  // Broker Aadhaar & UPI QR: accessible only by owning BROKER and ADMIN
  if (segments[0] === "kyc" && (segments[1] === "aadhaar" || segments[1] === "upi-qr")) {
    const brokerProfileId = segments[2];
    if (!brokerProfileId || !isBrokerUser(req)) {
      throw new ApiError(403, "Forbidden: Only the owning broker or an admin may access KYC files.");
    }
    const profile = await resolveBrokerProfileForUser(userId);
    if (!profile || profile.id !== brokerProfileId) {
      throw new ApiError(403, "Forbidden: You cannot access another broker's KYC or payout documents.");
    }
    return;
  }

  // Contract PDFs
  if (segments[0] === "contracts" && segments[1]) {
    await assertContractAccess(segments[1], req);
    return;
  }

  // Invoice PDFs
  if (segments[0] === "invoices" && segments[1]) {
    await assertInvoiceAccess(segments[1], req);
    return;
  }

  throw new ApiError(403, "Forbidden: Access to this vault object is restricted.");
}

// All vault routes require authentication
vaultRouter.use(requireAuth);

// Support raw binary uploads up to 5MB for PDF & image MIME types
vaultRouter.use(
  "/upload",
  express.raw({
    type: [...ALLOWED_VAULT_MIME_TYPES],
    limit: VAULT_MAX_FILE_BYTES,
  })
);

const uploadCategorySchema = z.enum([
  "BROKER_AADHAAR",
  "BROKER_UPI_QR",
  "CONTRACT_PDF",
  "CONTRACT_SIGNED_PDF",
  "INVOICE_PDF",
]);

/**
 * POST /api/v1/vault/upload
 * Supports raw binary upload (Content-Type: application/pdf | image/*) with headers:
 *   x-vault-category, x-entity-id (optional for broker self), x-file-name
 * OR JSON body: { category, entityId?, fileName?, mimeType?, dataUrl / dataBase64 }
 */
vaultRouter.post(
  "/upload",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, "Authentication required.");

    const isRawBinary = Buffer.isBuffer(req.body);
    let categoryRaw = "";
    let entityId: string | undefined;
    let fileName: string | undefined;
    let fileBuffer: Buffer;
    let mimeType: ReturnType<typeof normalizeVaultMimeType>;

    if (isRawBinary) {
      categoryRaw = String(req.headers["x-vault-category"] || "").trim();
      entityId = req.headers["x-entity-id"] ? String(req.headers["x-entity-id"]).trim() : undefined;
      fileName = req.headers["x-file-name"] ? String(req.headers["x-file-name"]).trim() : undefined;
      try {
        mimeType = normalizeVaultMimeType(String(req.headers["content-type"] || ""));
      } catch (err: any) {
        throw new ApiError(400, err.message);
      }
      fileBuffer = req.body as Buffer;
    } else {
      const jsonBody = z
        .object({
          category: uploadCategorySchema,
          entityId: z.string().trim().optional(),
          fileName: z.string().trim().max(180).optional(),
          mimeType: z.string().trim().optional(),
          dataUrl: z.string().optional(),
          dataBase64: z.string().optional(),
        })
        .parse(req.body || {});

      categoryRaw = jsonBody.category;
      entityId = jsonBody.entityId;
      fileName = jsonBody.fileName;
      const payload = jsonBody.dataUrl || jsonBody.dataBase64 || "";
      if (!payload) {
        throw new ApiError(400, "Missing file payload.");
      }
      try {
        const decoded = decodeBase64DataUrl(payload, jsonBody.mimeType);
        fileBuffer = decoded.buffer;
        mimeType = decoded.mimeType;
      } catch (err: any) {
        throw new ApiError(400, err.message || "Invalid file payload.");
      }
    }

    const categoryParsed = uploadCategorySchema.safeParse(categoryRaw);
    if (!categoryParsed.success) {
      throw new ApiError(
        400,
        "Invalid or missing x-vault-category (BROKER_AADHAAR, BROKER_UPI_QR, CONTRACT_PDF, CONTRACT_SIGNED_PDF, INVOICE_PDF)."
      );
    }
    const category = categoryParsed.data;

    if (!fileBuffer || fileBuffer.byteLength === 0) {
      throw new ApiError(400, "Uploaded file cannot be empty.");
    }
    if (fileBuffer.byteLength > VAULT_MAX_FILE_BYTES) {
      throw new ApiError(413, "File exceeds maximum allowed size of 5MB.");
    }

    // Category-specific MIME & RBAC enforcement
    if (category === "BROKER_AADHAAR" || category === "BROKER_UPI_QR") {
      if (mimeType === "application/pdf") {
        throw new ApiError(400, "This document must be an image (PNG, JPG, or WEBP).");
      }

      const matchesImage = mimeType === "image/png"
        ? fileBuffer.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
        : mimeType === "image/jpeg"
          ? fileBuffer.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
          : fileBuffer.toString("ascii", 0, 4) === "RIFF" && fileBuffer.toString("ascii", 8, 12) === "WEBP";
      if (!matchesImage) throw new ApiError(400, "The uploaded content does not match its image format.");

      let targetBrokerProfileId = entityId;
      if (isAdminUser(req)) {
        if (!targetBrokerProfileId) {
          throw new ApiError(400, "entityId (brokerProfileId) is required for admin uploads.");
        }
        const exists = await db.brokerProfile.findUnique({
          where: { id: targetBrokerProfileId },
          select: { id: true },
        });
        if (!exists) throw new ApiError(404, "Broker profile not found.");
      } else if (isBrokerUser(req)) {
        const ownProfile = await resolveBrokerProfileForUser(userId);
        if (!ownProfile) throw new ApiError(404, "Broker profile not found.");
        if (targetBrokerProfileId && targetBrokerProfileId !== ownProfile.id) {
          throw new ApiError(403, "Forbidden: You can only upload documents for your own broker profile.");
        }
        targetBrokerProfileId = ownProfile.id;
      } else {
        throw new ApiError(403, "Forbidden: Only brokers and admins can upload KYC or payout documents.");
      }

      const prefix = category === "BROKER_AADHAAR" ? "kyc/aadhaar" : "kyc/upi-qr";
      const key = buildVaultKey(prefix, targetBrokerProfileId, mimeType);
      const stored = await putVaultObject({
        key,
        body: fileBuffer,
        contentType: mimeType,
        originalName: fileName,
        uploadedBy: userId,
      });
      const vaultUrl = getVaultAccessUrl(stored.key);

      if (category === "BROKER_AADHAAR") {
        await db.brokerProfile.update({
          where: { id: targetBrokerProfileId },
          data: {
            kycStatus: "PENDING",
            kycVerifiedAt: null,
            kycSubmittedAt: null,
            aadhaarVaultKey: stored.key,
            aadhaarMimeType: stored.contentType,
            aadhaarFileSize: stored.size,
            aadhaarImageUrl: vaultUrl,
          },
        });
      } else {
        await db.brokerPayoutMethod.upsert({
          where: {
            brokerProfileId_type: {
              brokerProfileId: targetBrokerProfileId,
              type: "UPI",
            },
          },
          create: {
            brokerProfileId: targetBrokerProfileId,
            type: "UPI",
            isActive: true,
            qrVaultKey: stored.key,
            qrMimeType: stored.contentType,
            qrFileSize: stored.size,
            qrCodeUrl: vaultUrl,
          },
          update: {
            isActive: true,
            qrVaultKey: stored.key,
            qrMimeType: stored.contentType,
            qrFileSize: stored.size,
            qrCodeUrl: vaultUrl,
          },
        });
      }

      return res.status(201).json({
        success: true,
        data: {
          key: stored.key,
          url: vaultUrl,
          mimeType: stored.contentType,
          size: stored.size,
          storageProvider: stored.storageProvider,
        },
      });
    }

    if (category === "CONTRACT_PDF" || category === "CONTRACT_SIGNED_PDF") {
      if (mimeType !== "application/pdf") {
        throw new ApiError(400, "Contract uploads must be application/pdf.");
      }
      if (!entityId) {
        throw new ApiError(400, "entityId (contractId) is required.");
      }
      const contract = await assertContractAccess(entityId, req);
      if (category === "CONTRACT_PDF" && !isTeamOrAdminUser(req)) {
        throw new ApiError(403, "Forbidden: Only admin/team can upload base contract PDFs.");
      }

      const key = buildVaultKey("contracts", contract.id, mimeType);
      const stored = await putVaultObject({
        key,
        body: fileBuffer,
        contentType: mimeType,
        originalName: fileName || `contract-${contract.id}.pdf`,
        uploadedBy: userId,
      });

      const vaultUrl =
        category === "CONTRACT_PDF"
          ? `/api/v1/vault/contracts/${contract.id}/pdf`
          : getVaultAccessUrl(stored.key);

      await db.contract.update({
        where: { id: contract.id },
        data:
          category === "CONTRACT_PDF"
            ? { pdfVaultKey: stored.key, pdfUrl: vaultUrl }
            : { signedPdfVaultKey: stored.key, signedPdfUrl: vaultUrl },
      });

      return res.status(201).json({
        success: true,
        data: {
          key: stored.key,
          url: vaultUrl,
          mimeType: stored.contentType,
          size: stored.size,
          storageProvider: stored.storageProvider,
        },
      });
    }

    if (category === "INVOICE_PDF") {
      if (mimeType !== "application/pdf") {
        throw new ApiError(400, "Invoice uploads must be application/pdf.");
      }
      if (!isTeamOrAdminUser(req)) {
        throw new ApiError(403, "Forbidden: Only admin/team can upload invoice PDFs.");
      }
      if (!entityId) {
        throw new ApiError(400, "entityId (invoiceId) is required.");
      }

      const invoice = await assertInvoiceAccess(entityId, req);
      const key = buildVaultKey("invoices", invoice.id, mimeType);
      const stored = await putVaultObject({
        key,
        body: fileBuffer,
        contentType: mimeType,
        originalName: fileName || `${invoice.invoiceNumber}.pdf`,
        uploadedBy: userId,
      });

      const vaultUrl = `/api/v1/vault/invoices/${invoice.id}/pdf`;
      await db.invoice.update({
        where: { id: invoice.id },
        data: { pdfVaultKey: stored.key, pdfUrl: vaultUrl },
      });

      return res.status(201).json({
        success: true,
        data: {
          key: stored.key,
          url: vaultUrl,
          mimeType: stored.contentType,
          size: stored.size,
          storageProvider: stored.storageProvider,
        },
      });
    }

    throw new ApiError(400, "Unsupported upload category.");
  })
);

/**
 * GET /api/v1/vault/object?key=<objectKey>
 * Streams a private vault file after strict RBAC ownership verification.
 */
vaultRouter.get(
  "/object",
  asyncHandler(async (req: Request, res: Response) => {
    const rawKey = String(req.query.key || "").trim();
    if (!rawKey) {
      throw new ApiError(400, "Missing object key.");
    }

    let key: string;
    try {
      key = sanitizeVaultKey(rawKey);
    } catch {
      throw new ApiError(400, "Invalid vault object key.");
    }

    await assertVaultKeyReadAccess(key, req);

    const obj = await getVaultObject(key);
    if (!obj) {
      throw new ApiError(404, "Requested document was not found in the private vault.");
    }

    const download = String(req.query.download || "") === "1";
    const safeFileName = (obj.originalName || key.split("/").pop() || "document").replace(/"/g, "");

    res.setHeader("Content-Type", obj.contentType);
    res.setHeader("Content-Length", String(obj.size));
    res.setHeader(
      "Content-Disposition",
      `${download ? "attachment" : "inline"}; filename="${safeFileName}"`
    );
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(200).send(Buffer.from(obj.body));
  })
);

/**
 * GET /api/v1/vault/contracts/:id/pdf
 * Authenticated contract PDF download/preview backed by R2/local Vault.
 */
vaultRouter.get(
  "/contracts/:id/pdf",
  asyncHandler(async (req: Request, res: Response) => {
    const contract = await assertContractAccess(req.params.id, req);
    const contractNumber = `AXV-CNT-${contract.id.slice(-6).toUpperCase()}`;
    const download = String(req.query.download || "") === "1";

    const pdfBuffer = await contractPaper(contract);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `${download ? "attachment" : "inline"}; filename="${contractNumber}.pdf"`
    );
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).send(pdfBuffer);
  })
);

/**
 * GET /api/v1/vault/invoices/:id/pdf
 * Authenticated invoice PDF download/preview backed by R2/local Vault.
 */
vaultRouter.get(
  "/invoices/:id/pdf",
  asyncHandler(async (req: Request, res: Response) => {
    const invoice = await assertInvoiceAccess(req.params.id, req);
    const pr = invoice.paymentRequest;
    const download = String(req.query.download || "") === "1";

    if (invoice.pdfVaultKey) {
      const existing = await getVaultObject(invoice.pdfVaultKey);
      if (existing) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          `${download ? "attachment" : "inline"}; filename="${invoice.invoiceNumber}.pdf"`
        );
        res.setHeader("Cache-Control", "private, no-store");
        return res.status(200).send(Buffer.from(existing.body));
      }
    }

    const payerName = pr.project?.client?.fullName || pr.partnerProject?.clientName || "Valued Client";
    const payerCompany = pr.project?.client?.companyName || pr.partnerProject?.companyName || "";
    const payerEmail = pr.project?.client?.email || pr.partnerProject?.clientEmail || "";
    const payerPhone = pr.project?.client?.phone || pr.partnerProject?.clientPhone || null;
    const projectTitle = pr.project?.title || pr.partnerProject?.projectName || pr.label;
    const totalProjectCost = invoice.totalCost || pr.project?.quotedAmount || pr.amount;
    const paidToDate = invoice.paidAmount || pr.project?.paidAmount || pr.amount;
    const remainingBalance =
      typeof invoice.remainingAmount === "number"
        ? invoice.remainingAmount
        : Math.max(0, totalProjectCost - paidToDate);
    const expectedCompletionDate =
      pr.project?.dueDate?.toISOString().split("T")[0] ||
      pr.partnerProject?.expectedDeliveryDate?.toISOString().split("T")[0] ||
      null;

    const pdfBuffer = generateInvoicePdfBuffer({
      invoiceNumber: invoice.invoiceNumber,
      date: new Date(invoice.issuedAt).toISOString().split("T")[0],
      clientName: payerName,
      clientCompany: payerCompany || null,
      clientEmail: payerEmail,
      clientPhone: payerPhone,
      projectTitle,
      serviceType: pr.project?.serviceType || pr.partnerProject?.requiredService || "Custom Software",
      label: pr.label,
      amount: pr.amount,
      currency: pr.currency || "INR",
      gateway: pr.gateway,
      paymentMode: pr.paymentMode,
      gatewayPaymentId: pr.gatewayPaymentId,
      paidAt: pr.paidAt ? new Date(pr.paidAt).toISOString().split("T")[0] : null,
      totalProjectCost,
      paidToDate,
      remainingBalance,
      expectedCompletionDate,
    });

    try {
      const key = buildVaultKey("invoices", invoice.id, "application/pdf");
      await putVaultObject({
        key,
        body: pdfBuffer,
        contentType: "application/pdf",
        originalName: `${invoice.invoiceNumber}.pdf`,
        uploadedBy: req.user?.id || "system",
      });
      await db.invoice.update({
        where: { id: invoice.id },
        data: {
          pdfVaultKey: key,
          pdfUrl: `/api/v1/vault/invoices/${invoice.id}/pdf`,
        },
      });
    } catch {
      // Non-fatal
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `${download ? "attachment" : "inline"}; filename="${invoice.invoiceNumber}.pdf"`
    );
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).send(pdfBuffer);
  })
);
