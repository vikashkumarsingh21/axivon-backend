import type { Prisma } from "@prisma/client";
import type { ContractMergeData } from "../contract-templates/standard-service-agreement";
import { ApiError } from "../api-error";
import { calculateAdvance } from "../finance";
import { getVaultObject } from "../storage/vault";
import { generateContractPdfBuffer } from "./pdf-generator";

const brokerProfile = {
  select: { userId: true, user: { select: { email: true, name: true, status: true } } },
} as const;

const milestones = {
  where: { isClientVisible: true },
  orderBy: { order: "asc" },
} as const;

export const projectDetails = {
  client: { select: { userId: true, fullName: true, companyName: true, email: true, phone: true, gstNumber: true } },
  brokerProfile,
  milestones,
} as const;

export const documentInclude = {
  project: { include: projectDetails },
  partnerProject: { include: { brokerProfile, milestones } },
} satisfies Prisma.ContractInclude;

export type DocumentContract = Prisma.ContractGetPayload<{ include: typeof documentInclude }>;

type Milestone = {
  title: string;
  targetDate: Date | null;
  paymentAmount?: number | null;
  paymentPercentage?: number | null;
};

function schedule(rows: Milestone[]) {
  return rows.map(row => ({
    title: row.title,
    ...(row.targetDate && { targetDate: row.targetDate.toISOString() }),
    ...(row.paymentAmount != null && { amount: row.paymentAmount }),
    ...(row.paymentPercentage != null && { percentage: row.paymentPercentage }),
  }));
}

export function projectSnapshot(project: NonNullable<DocumentContract["project"]>) {
  if (!project.client) throw new ApiError(409, "Link the client before preparing an agreement.");
  return {
    projectTitle: project.title,
    serviceType: project.serviceType,
    currency: project.currency,
    startDate: project.startDate?.toISOString() ?? null,
    clientName: project.client.fullName,
    clientCompany: project.client.companyName,
    clientEmail: project.client.email,
    clientPhone: project.client.phone,
    clientGst: project.client.gstNumber,
    milestones: schedule(project.milestones),
  };
}

type Snapshot = ReturnType<typeof projectSnapshot> & { timeline?: string; paymentTerms?: string; paymentRequestId?: string };

export function contractData(contract: DocumentContract): ContractMergeData {
  const { project, partnerProject: partner } = contract;
  const saved = contract.documentData as Partial<Snapshot> | null;
  const amount = contract.totalCost ?? project?.quotedAmount ?? partner?.finalProjectValue ?? "";
  const advance = contract.advanceAmount ?? (typeof amount === "number" && amount > 0 ? calculateAdvance(amount) : null);
  return {
    contractNumber: "AXV-CNT-" + contract.id.slice(-6).toUpperCase(),
    date: contract.createdAt.toISOString(),
    projectTitle: saved?.projectTitle || project?.title || partner?.projectName || "Professional services",
    serviceType: saved?.serviceType || project?.serviceType || partner?.requiredService || "Professional services",
    clientName: saved?.clientName || project?.client?.fullName || partner?.clientName || contract.signerName || "Client",
    clientCompany: saved ? saved.clientCompany : project?.client?.companyName || partner?.companyName,
    clientEmail: saved?.clientEmail || project?.client?.email || partner?.clientEmail || contract.signerEmail || "",
    clientPhone: saved?.clientPhone ?? project?.client?.phone ?? partner?.clientPhone ?? "",
    clientGst: saved ? saved.clientGst : project?.client?.gstNumber || partner?.gstNumber,
    startDate: saved ? saved.startDate : project?.startDate?.toISOString() || partner?.startedAt?.toISOString(),
    dueDate: contract.expectedCompletionDate?.toISOString() ?? (saved ? null :
      project?.dueDate?.toISOString() || partner?.expectedDeliveryDate?.toISOString()),
    timeline: saved?.timeline || partner?.expectedTimeline,
    scope: contract.scopeSummary ?? project?.description ?? partner?.detailedRequirement ?? "",
    amount,
    currency: saved?.currency || project?.currency || "INR",
    advanceAmount: advance,
    paymentTerms: saved?.paymentTerms,
    paymentRequestId: saved?.paymentRequestId,
    milestones: saved?.milestones ?? schedule(project?.milestones ?? partner?.milestones ?? []),
    signedAt: contract.signedAt?.toISOString(),
    signerName: contract.signerName,
  };
}

export async function contractPaper(contract: DocumentContract) {
  const data = contractData(contract);
  // Keep the original immutable. Manually uploaded signatures use the separate signed-file route.
  const key = contract.signatureMethod === "E_SIGN_PROVIDER" && contract.signedPdfVaultKey
    ? contract.signedPdfVaultKey : contract.pdfVaultKey;
  if (key) {
    const file = await getVaultObject(key);
    if (!file) throw new ApiError(503, "The original agreement is temporarily unavailable.");
    return Buffer.from(file.body);
  }
  return generateContractPdfBuffer(data);
}
