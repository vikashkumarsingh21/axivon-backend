import { db } from "@/lib/db";
import { ClientSource, ClientStatus, ProjectStatus, ServiceType, Prisma } from "@prisma/client";

export const SERVICE_TYPE_LABELS: Record<ServiceType, string> = {
  WEB_DEV: "Web Development",
  MOBILE_APP: "Mobile App Development",
  AI_SOLUTIONS: "AI Solutions",
  DIGITAL_MARKETING: "Digital Marketing",
  SEO: "SEO Services",
  CUSTOM_SOFTWARE: "Custom Software Development",
  CLOUD_SOLUTIONS: "Cloud Solutions",
  UI_UX_DESIGN: "UI/UX Design",
  WORKFLOW_AUTOMATION: "Workflow Automation",
  ROBOTICS_IOT: "Robotics & IoT",
  OTHER: "Other Solution",
};

export const CLIENT_SOURCE_LABELS: Record<ClientSource, string> = {
  WEBSITE_FORM: "Website Form",
  MANUAL_ADMIN: "Manual Admin",
  PARTNER_REFERRAL: "Partner Referral",
};

export const CLIENT_STATUS_LABELS: Record<ClientStatus, string> = {
  NEW: "New Lead",
  CONTACTED: "Contacted",
  QUALIFIED: "Qualified",
  ACTIVE: "Active Client",
  INACTIVE: "Inactive",
};

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  INQUIRY: "Inquiry",
  PROPOSAL_SENT: "Proposal Sent",
  CONTRACT_PENDING: "Contract Pending",
  CONTRACT_SIGNED: "Contract Signed",
  IN_PROGRESS: "In Progress",
  ACTIVE: "Active",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
};

/**
 * Maps incoming form string / text to a valid ServiceType enum
 */
export function mapToServiceType(service?: string | null): ServiceType {
  if (!service) return "CUSTOM_SOFTWARE";
  const s = service.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (s.includes("web") || s.includes("site") || s.includes("portal")) return "WEB_DEV";
  if (s.includes("mobile") || s.includes("app") || s.includes("ios") || s.includes("android")) return "MOBILE_APP";
  if (s.includes("ai") || s.includes("artificial") || s.includes("ml") || s.includes("machine") || s.includes("gpt")) return "AI_SOLUTIONS";
  if (s.includes("seo") || s.includes("ranking") || s.includes("search")) return "SEO";
  if (s.includes("market") || s.includes("digital") || s.includes("social") || s.includes("ads")) return "DIGITAL_MARKETING";
  if (s.includes("cloud") || s.includes("devops") || s.includes("aws") || s.includes("server")) return "CLOUD_SOLUTIONS";
  if (s.includes("design") || s.includes("ui") || s.includes("ux") || s.includes("figma")) return "UI_UX_DESIGN";
  if (s.includes("automation") || s.includes("workflow") || s.includes("n8n")) return "WORKFLOW_AUTOMATION";
  if (s.includes("robot") || s.includes("iot") || s.includes("hardware")) return "ROBOTICS_IOT";
  if (s.includes("software") || s.includes("saas") || s.includes("custom") || s.includes("backend")) return "CUSTOM_SOFTWARE";
  return "CUSTOM_SOFTWARE";
}

/**
 * Parses numeric budget string (e.g., "₹50,000 - ₹1,50,000" -> 50000 or number)
 */
export function parseQuotedBudget(budget?: string | number | null): number {
  if (!budget) return 0;
  if (typeof budget === "number") return budget;
  const digits = budget.replace(/[^0-9]/g, "");
  if (!digits) return 0;
  // If range like 50000150000, take the lower bound from the first token
  const firstToken = budget.split(/[-–—to]/)[0].replace(/[^0-9]/g, "");
  return firstToken ? parseInt(firstToken, 10) : parseInt(digits, 10);
}

export interface PublicInquiryInput {
  name: string;
  email: string;
  phone?: string | null;
  companyName?: string | null;
  service?: string | null;
  message?: string | null;
  budget?: string | number | null;
  sourcePage?: string | null;
  metadata?: Record<string, any>;
}

/**
 * Creates Client (source=WEBSITE_FORM, status=NEW) + Project (status=INQUIRY)
 * in a single atomic database transaction.
 */
export async function createClientFromPublicInquiry(
  tx: Prisma.TransactionClient,
  input: PublicInquiryInput
) {
  const normalizedName = input.name.trim();
  const normalizedEmail = input.email.trim().toLowerCase();
  const phone = input.phone ? String(input.phone).trim() : "Not provided";
  const company = input.companyName ? String(input.companyName).trim() : null;
  const serviceType = mapToServiceType(input.service);
  const quotedAmount = parseQuotedBudget(input.budget);

  // 1. Create Client
  const client = await tx.client.create({
    data: {
      fullName: normalizedName,
      companyName: company,
      email: normalizedEmail,
      phone,
      source: "WEBSITE_FORM",
      status: "NEW",
    },
  });

  // 2. Create Project
  const serviceLabel = SERVICE_TYPE_LABELS[serviceType] || "General Software Inquiry";
  const projectTitle = company
    ? `${company} — ${serviceLabel}`
    : `${normalizedName} — ${serviceLabel}`;

  const project = await tx.project.create({
    data: {
      clientId: client.id,
      title: projectTitle,
      name: projectTitle,
      description: input.message ? String(input.message).trim() : `Inquiry submitted via public contact form for ${serviceLabel}.`,
      serviceType,
      status: "INQUIRY",
      quotedAmount,
      currency: "INR",
    },
  });

  // 3. Log Initial Activity
  const activityLog = await tx.clientActivityLog.create({
    data: {
      clientId: client.id,
      projectId: project.id,
      action: "CLIENT_INQUIRY_RECEIVED",
      meta: {
        source: "WEBSITE_FORM",
        serviceRequested: input.service || serviceLabel,
        serviceType,
        budgetQuoted: quotedAmount,
        sourcePage: input.sourcePage || "/contact",
        messageSummary: input.message ? input.message.slice(0, 200) : null,
        timestamp: new Date().toISOString(),
        ...(input.metadata || {}),
      },
    },
  });

  return { client, project, activityLog };
}
