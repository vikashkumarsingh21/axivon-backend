import type { ContractMergeData } from "../contract-templates/standard-service-agreement";
import { COMPANY_LEGAL } from "../../config/companyLegal";
import { createPaper, displayDate, pine } from "../pdf/paper";

export function money(amount: number | string, currency: string): string {
  if (amount === "") return "To be agreed";
  const value = typeof amount === "number" ? amount.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : amount;
  return currency === "INR" ? "₹" + value : currency + " " + value;
}

export function paymentSummary(data: ContractMergeData): string {
  const parts: string[] = [];
  const advance = data.advanceAmount;
  if (advance != null && typeof data.amount === "number") {
    const balance = Math.round((data.amount - advance) * 100) / 100;
    parts.push(`Advance due: ${money(advance, data.currency)}. Balance after advance: ${money(balance, data.currency)}.`);
  }
  if (data.paymentTerms?.trim()) parts.push(data.paymentTerms.trim());
  return parts.join("\n") || "Confirm the payment schedule in writing before signing.";
}

export async function generateContractPdfBuffer(data: ContractMergeData): Promise<Buffer> {
  const paper = await createPaper("Service agreement", data.contractNumber, data.date);
  paper.text("Service agreement", 25, 5, paper.bold);
  paper.text(data.projectTitle, 15, 13, paper.bold, pine);
  paper.summary([
    ["Project fee", money(data.amount, data.currency)],
    ["Commencement", displayDate(data.startDate)],
    ["Target submission", displayDate(data.dueDate)],
  ]);

  paper.section("Parties");
  paper.row("Service provider", "Axivon Technologies, represented by " + COMPANY_LEGAL.authorizedSignatory.name + ", Founder & CEO");
  paper.row("Client", [data.clientName, data.clientCompany].filter(Boolean).join("  /  "));
  paper.row("Contact", [data.clientEmail, data.clientPhone].filter(Boolean).join("  /  "));
  if (data.clientGst) paper.row("Client GSTIN", data.clientGst);
  paper.space(15);
  paper.section("Scope and schedule", "01");
  paper.text(data.serviceType.replace(/_/g, " "), 10, 4, paper.bold, pine);
  paper.text(data.scope || "The parties will confirm the scope in writing before signing.");
  if (data.timeline) paper.row("Timeline", data.timeline);
  data.milestones?.forEach((milestone, i) => {
    const details = [milestone.title];
    if (milestone.targetDate) details.push(displayDate(milestone.targetDate));
    if (milestone.amount != null) details.push(money(milestone.amount, data.currency));
    if (milestone.percentage != null) details.push(milestone.percentage + "%");
    paper.row("Milestone " + (i + 1), details.join("   /   "));
  });
  paper.space(10);
  paper.section("Fees and payment", "02");
  paper.text(paymentSummary(data));
  paper.text("The agreed fee and schedule describe amounts due. Payment receipts are issued separately.");
  paper.section("Inputs and changes", "03");
  paper.text("The client supplies the content, decisions and access needed for delivery. Both parties must agree in writing to changes in scope, cost or delivery dates before extra work begins.");

  paper.newPage();
  paper.text("Completion and signing", 22, 9, paper.bold);
  paper.text(data.projectTitle, 12, 13, paper.bold, pine);
  paper.section("Delivery and handover", "04");
  paper.text("Axivon will deliver the work listed in the scope and provide the agreed files and access. Hosting, deployment, third-party services and ongoing support follow the agreed project scope.");
  paper.section("Review and acceptance", "05");
  paper.text("The client will review submitted work within seven business days and provide written acceptance or a consolidated list of in-scope defects. Axivon will address those defects and resubmit for review.");
  paper.section("Ownership", "06");
  paper.text("After full payment, the client owns the project-specific code, designs and deliverables. Axivon retains its pre-existing tools and reusable components. Third-party licences continue to apply.");
  paper.section("Confidentiality", "07");
  paper.text("Both parties will protect non-public business information, source code, credentials and personal data, using them only for the project or as required by law.");
  paper.section("Disputes and governing law", "08");
  paper.text(`Both parties will first seek a written resolution. Indian law applies. Unresolved disputes are subject to the exclusive jurisdiction of the ${COMPANY_LEGAL.jurisdiction.courts}.`);
  paper.reserve(174);
  paper.text("By signing, the authorised representatives accept the scope, fees and terms of this agreement.", 10, 17);
  paper.sign({ name: data.signerName || data.clientName, signedAt: data.signedAt });
  return paper.finish();
}
