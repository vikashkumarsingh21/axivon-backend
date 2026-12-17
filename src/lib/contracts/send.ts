import { db } from "../db";
import { buildVaultKey, deleteVaultObject, putVaultObject } from "../storage/vault";
import { ApiError } from "../api-error";
import { isEmailTestMode, isOutboundEmailConfigured } from "../email/config";
import { dispatchEmailWithStatus } from "../email/dispatch";
import { contractData, contractPaper, documentInclude, type DocumentContract } from "./document";
import { money } from "./pdf-generator";

export async function deliverContract(contract: DocumentContract, appUrl: string, paymentUrl?: string) {
  if (!isOutboundEmailConfigured() || isEmailTestMode()) {
    return {
      emailSent: false, brokerEmailSent: null, emailProvider: "unavailable",
      emailError: "Live email delivery is disabled or not configured.",
    };
  }
  const data = contractData(contract);
  const dispatchId = "contract:" + contract.id + ":" + (contract.sentAt ?? contract.createdAt).getTime();
  if (!paymentUrl && (data.paymentRequestId || contract.projectId)) {
    const request = await db.paymentRequest.findFirst({
      where: {
        ...(data.paymentRequestId ? { id: data.paymentRequestId } : {}),
        ...(contract.projectId ? { projectId: contract.projectId } : {}),
        status: "PENDING",
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
      select: { gatewayLinkUrl: true, token: true },
    });
    if (request) paymentUrl = request.gatewayLinkUrl || appUrl + "/pay/" + request.token;
  }
  if (!contract.pdfVaultKey && (!data.scope.trim() || data.amount === "")) {
    throw new ApiError(409, "Complete the scope and fee before sending the agreement.");
  }
  if (!data.clientEmail || !contract.signToken) throw new ApiError(409, "Missing contract recipient or review link.");
  const pdf = await contractPaper(contract);
  // Pin the exact bytes emailed. Draft previews never populate this key.
  if (!contract.pdfVaultKey) {
    const key = buildVaultKey("contracts", contract.id, "application/pdf");
    await putVaultObject({ key, body: pdf, contentType: "application/pdf", originalName: data.contractNumber + ".pdf" });
    const pinned = await db.contract.updateMany({
      where: { id: contract.id, pdfVaultKey: null }, data: { pdfVaultKey: key },
    });
    if (!pinned.count) {
      await deleteVaultObject(key);
      throw new ApiError(409, "The agreement changed. Reload before sending.");
    }
  }
  const attachments = [{
    filename: data.contractNumber + ".pdf",
    contentType: "application/pdf",
    contentBase64: pdf.toString("base64"),
  }];
  const details = {
    projectTitle: data.projectTitle,
    contractNumber: data.contractNumber,
    serviceType: data.serviceType.replace(/_/g, " "),
    currency: data.currency,
    amount: data.amount.toLocaleString("en-IN"),
    advanceAmount: data.advanceAmount != null ? money(data.advanceAmount, data.currency) : "",
    expectedCompletionDate: [data.timeline, data.dueDate?.slice(0, 10)].filter(Boolean).join(" / "),
  };
  const delivery = await dispatchEmailWithStatus({
    to: data.clientEmail,
    templateKey: "CONTRACT_SENT",
    type: "CONTRACT_SENT",
    clientId: contract.project?.clientId ?? undefined,
    projectId: contract.projectId ?? undefined,
    eventKey: dispatchId + ":client",
    variables: {
      ...details,
      name: data.clientName,
      clientName: data.clientName,
      signToken: contract.signToken,
      signUrl: appUrl + "/contracts/" + encodeURIComponent(contract.signToken),
      contractUrl: appUrl + "/api/v1/public/contracts/" + contract.id + "/pdf?token=" + encodeURIComponent(contract.signToken),
      paymentUrl,
    },
    attachments,
  });
  const broker = (contract.project?.brokerProfile || contract.partnerProject?.brokerProfile)?.user;
  if (!delivery.emailSent || !broker?.email || broker.status !== "ACTIVE" ||
      broker.email.toLowerCase() === data.clientEmail.toLowerCase()) {
    return { ...delivery, brokerEmailSent: null };
  }
  // A broker receives a separate copy without the client's signing credentials.
  const copy = await dispatchEmailWithStatus({
    to: broker.email,
    type: "CONTRACT_SENT",
    templateKey: "CONTRACT_BROKER_COPY",
    projectId: contract.projectId ?? undefined,
    eventKey: dispatchId + ":broker",
    variables: { ...details, name: broker.name, paymentUrl },
    attachments,
  });
  return { ...delivery, brokerEmailSent: copy.emailSent };
}

// A retry job contains only the record ID and issuance time. Re-read the private
// PDF and the current link instead of persisting signing credentials in a job.
export async function retryContractDelivery(id: string, sentAt: string, appUrl: string) {
  const contract = await db.contract.findFirst({
    where: { id, sentAt: new Date(sentAt), status: { in: ["SENT_FOR_SIGNATURE", "SENT", "VIEWED"] } },
    include: documentInclude,
  });
  if (!contract || (contract.expiresAt && contract.expiresAt <= new Date())) return;
  const result = await deliverContract(contract, appUrl);
  if (!result.emailSent || result.brokerEmailSent === false) throw new Error("Contract email delivery failed.");
}
