import { COMPANY_LEGAL } from "@/config/companyLegal";

/**
 * Escapes characters for PDF stream string literal syntax.
 */
function escapePdfText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " "); // Printable ASCII & Latin-1 only
}

export interface InvoiceData {
  invoiceNumber: string;
  date: string;
  clientName: string;
  clientCompany?: string | null;
  clientEmail: string;
  clientPhone?: string | null;
  clientAddress?: string | null;
  clientGst?: string | null;
  projectTitle: string;
  serviceType: string;
  label: string; // e.g. "Advance Payment", "Sprint 1 Milestone"
  amount: number;
  currency: string;
  gateway: string;
  paymentMode?: string | null;
  gatewayPaymentId?: string | null;
  paidAt?: string | null;
  companyGst?: string | null;
  totalProjectCost?: number | null;
  paidToDate?: number | null;
  remainingBalance?: number | null;
  expectedCompletionDate?: string | null;
}

/**
 * Generates an official Tax Invoice & Payment Receipt as a pure PDF-1.4 binary buffer.
 * Zero external native dependencies, ultra-lightweight, 100% Vercel / serverless compatible.
 */
export function generateInvoicePdfBuffer(data: InvoiceData): Buffer {
  const invNumber = data.invoiceNumber || "AXV-INV-001";
  const dateStr = data.date || new Date().toISOString().split("T")[0];
  const clientName = data.clientName || "Valued Client";
  const companyName = data.clientCompany ? data.clientCompany : "Independent Client";
  const projectTitle = data.projectTitle || "Software Engineering Services";
  const label = data.label || "Project Milestone Disbursement";
  const currency = (data.currency || "INR").toUpperCase();
  const amountStr = `${currency} ${data.amount.toLocaleString("en-IN")}`;
  const isCash = data.paymentMode?.toUpperCase() === "CASH" || data.gateway === "CASH";
  const paymentModeLabel = isCash ? "CASH / DIRECT OFFLINE SETTLEMENT" : "ONLINE PAYMENT";
  const gatewayInfo = isCash
    ? (data.gatewayPaymentId ? `Direct Settlement Receipt [${data.gatewayPaymentId}]` : "Cash / Bank Direct Verified")
    : data.gatewayPaymentId
    ? `${data.gateway} [Txn: ${data.gatewayPaymentId.slice(0, 24)}]`
    : `${data.gateway} Online Payment`;
  const paidDateStr = data.paidAt || dateStr;

  const hasCompanyGst = Boolean(data.companyGst && data.companyGst.trim().length > 0);
  const docTitle = hasCompanyGst
    ? `${COMPANY_LEGAL.companyName} — TAX INVOICE & RECEIPT`
    : `${COMPANY_LEGAL.companyName} — COMMERCIAL INVOICE / BILL OF SUPPLY`;

  const hasBalanceSummary =
    typeof data.totalProjectCost === "number" && data.totalProjectCost > 0;
  const totalCostStr = hasBalanceSummary
    ? `${currency} ${(data.totalProjectCost || 0).toLocaleString("en-IN")}`
    : amountStr;
  const paidToDateStr =
    typeof data.paidToDate === "number"
      ? `${currency} ${data.paidToDate.toLocaleString("en-IN")}`
      : amountStr;
  const remainingStr =
    typeof data.remainingBalance === "number"
      ? `${currency} ${Math.max(0, data.remainingBalance).toLocaleString("en-IN")}`
      : `${currency} 0`;
  const completionStr = data.expectedCompletionDate || "As per project schedule";
  const paymentStatusText =
    typeof data.remainingBalance === "number" && data.remainingBalance > 0
      ? `PARTIAL / MILESTONE VERIFIED (BALANCE DUE: ${remainingStr})`
      : "PAID IN FULL (SUCCESSFULLY VERIFIED)";

  // PDF Page Stream Content (Points: 595.28 x 841.89 = A4)
  const streamLines: string[] = [
    // Header background accent bar
    "0.06 0.09 0.16 rg", // Deep dark slate fill
    "0 790 595.28 52 re f",

    // Header title
    "1 1 1 rg", // White
    "BT",
    "/F2 15 Tf",
    "40 812 Td",
    `(${escapePdfText(docTitle)}) Tj`,
    "ET",

    // Subtitle / reference
    "0.91 0.63 0.39 rg", // Axivon Gold #e8a064
    "BT",
    "/F1 9 Tf",
    "40 798 Td",
    `(${escapePdfText(`INVOICE REF: ${invNumber}   |   STATUS: PAID & VERIFIED   |   DATE: ${dateStr}`)}) Tj`,
    "ET",

    // Section 1: Parties
    "0.1 0.1 0.1 rg",
    "BT",
    "/F2 12 Tf",
    "40 760 Td",
    `(${escapePdfText("1. ISSUER & BILL TO DETAILS")}) Tj`,
    "ET",

    // Issuer (Axivon) Box
    "0.96 0.97 0.98 rg",
    "40 670 245 80 re f",
    "0.85 0.88 0.91 RG",
    "40 670 245 80 re s",
    "0.2 0.25 0.3 rg",
    "BT",
    "/F2 9 Tf",
    "50 735 Td",
    `(${escapePdfText("ISSUER (SERVICE PROVIDER)")}) Tj`,
    "/F1 8.5 Tf",
    "0 -13 Td",
    `(${escapePdfText(COMPANY_LEGAL.companyName)}) Tj`,
    "0 -12 Td",
    `(${escapePdfText(hasCompanyGst ? `GSTIN: ${data.companyGst} | MSME: ${COMPANY_LEGAL.msmeUdyamNumber}` : `MSME Reg: ${COMPANY_LEGAL.msmeUdyamNumber}`)}) Tj`,
    "0 -12 Td",
    `(${escapePdfText(`Email: ${COMPANY_LEGAL.billingEmail} | ${COMPANY_LEGAL.phone}`)}) Tj`,
    "ET",

    // Client Box
    "0.96 0.97 0.98 rg",
    "310 670 245 80 re f",
    "0.85 0.88 0.91 RG",
    "310 670 245 80 re s",
    "0.2 0.25 0.3 rg",
    "BT",
    "/F2 9 Tf",
    "320 735 Td",
    `(${escapePdfText("BILLED TO (CUSTOMER)")}) Tj`,
    "/F1 8.5 Tf",
    "0 -13 Td",
    `(${escapePdfText(`${clientName.slice(0, 32)} (${companyName.slice(0, 24)})`)}) Tj`,
    "0 -12 Td",
    `(${escapePdfText(`Email: ${data.clientEmail.slice(0, 34)}`)}) Tj`,
    "0 -12 Td",
    `(${escapePdfText(data.clientGst ? `GSTIN: ${data.clientGst}` : `Phone: ${data.clientPhone || "N/A"}`)}) Tj`,
    "0 -12 Td",
    `(${escapePdfText(data.clientAddress ? data.clientAddress.slice(0, 38) : "Registered Client Account")}) Tj`,
    "ET",

    // Section 2: Invoice Particulars & Itemized Table
    "0.1 0.1 0.1 rg",
    "BT",
    "/F2 12 Tf",
    "40 635 Td",
    `(${escapePdfText("2. STATEMENT OF CHARGES & SETTLEMENT")}) Tj`,
    "ET",

    // Table Header Bar
    "0.14 0.18 0.24 rg",
    "40 605 515 22 re f",
    "1 1 1 rg",
    "BT",
    "/F2 9 Tf",
    "50 612 Td",
    `(${escapePdfText("DESCRIPTION / MILESTONE")}) Tj`,
    "320 612 Td",
    `(${escapePdfText("PROJECT CODE")}) Tj`,
    "450 612 Td",
    `(${escapePdfText("AMOUNT PAID")}) Tj`,
    "ET",

    // Table Row 1
    "0.98 0.99 1.0 rg",
    "40 560 515 45 re f",
    "0.85 0.88 0.91 RG",
    "40 560 515 45 re s",
    "0.1 0.1 0.1 rg",
    "BT",
    "/F2 10 Tf",
    "50 585 Td",
    `(${escapePdfText(`${label.slice(0, 40)} — ${projectTitle.slice(0, 32)}`)}) Tj`,
    "/F1 8.5 Tf",
    "0.3 0.35 0.4 rg",
    "0 -14 Td",
    `(${escapePdfText(`Domain: ${data.serviceType} | Mode: ${paymentModeLabel}`)}) Tj`,
    "/F2 9 Tf",
    "0.1 0.1 0.1 rg",
    "320 585 Td",
    `(${escapePdfText(invNumber)}) Tj`,
    "/F2 11 Tf",
    "0.02 0.47 0.34 rg", // Emerald green
    "450 585 Td",
    `(${escapePdfText(amountStr)}) Tj`,
    "ET",

    // Section 3: Payment Verification & Transaction Summary
    "0.1 0.1 0.1 rg",
    "BT",
    "/F2 12 Tf",
    "40 525 Td",
    `(${escapePdfText("3. TRANSACTION & RECEIPT VERIFICATION")}) Tj`,
    "ET",

    // Receipt Summary Box
    "0.96 0.97 0.98 rg",
    "40 420 515 95 re f",
    "0.85 0.88 0.91 RG",
    "40 420 515 95 re s",
    "BT",
    "/F2 9 Tf",
    "0.15 0.2 0.25 rg",
    "55 495 Td",
    `(${escapePdfText("PAYMENT MODE:")}) Tj`,
    "/F1 9 Tf",
    "190 495 Td",
    `(${escapePdfText(paymentModeLabel)}) Tj`,
    "/F2 9 Tf",
    "55 475 Td",
    `(${escapePdfText("TRANSACTION REFERENCE / ID:")}) Tj`,
    "/F1 9 Tf",
    "190 475 Td",
    `(${escapePdfText(gatewayInfo)}) Tj`,
    "/F2 9 Tf",
    "55 455 Td",
    `(${escapePdfText("SETTLEMENT TIMESTAMP:")}) Tj`,
    "/F1 9 Tf",
    "190 455 Td",
    `(${escapePdfText(paidDateStr)}) Tj`,
    "/F2 9 Tf",
    "55 435 Td",
    `(${escapePdfText("PAYMENT STATUS:")}) Tj`,
    "/F2 10 Tf",
    "0.02 0.47 0.34 rg",
    "190 435 Td",
    `(${escapePdfText(paymentStatusText)}) Tj`,
    "ET",

    // Balance & Timeline Summary Box
    "0.96 0.97 0.98 rg",
    "40 215 515 75 re f",
    "0.85 0.88 0.91 RG",
    "40 215 515 75 re s",
    "BT",
    "/F2 9 Tf",
    "0.15 0.2 0.25 rg",
    "55 272 Td",
    `(${escapePdfText("TOTAL PROJECT COST:")}) Tj`,
    "/F1 9 Tf",
    "180 272 Td",
    `(${escapePdfText(totalCostStr)}) Tj`,
    "/F2 9 Tf",
    "310 272 Td",
    `(${escapePdfText("PAID TO DATE:")}) Tj`,
    "/F1 9 Tf",
    "410 272 Td",
    `(${escapePdfText(paidToDateStr)}) Tj`,
    "/F2 9 Tf",
    "55 250 Td",
    `(${escapePdfText("REMAINING BALANCE:")}) Tj`,
    "/F2 9.5 Tf",
    "0.75 0.25 0.1 rg",
    "180 250 Td",
    `(${escapePdfText(remainingStr)}) Tj`,
    "/F2 9 Tf",
    "0.15 0.2 0.25 rg",
    "55 228 Td",
    `(${escapePdfText("EXPECTED COMPLETION:")}) Tj`,
    "/F1 9 Tf",
    "180 228 Td",
    `(${escapePdfText(completionStr)}) Tj`,
    "ET",

    // Total Amount Box
    "0.06 0.09 0.16 rg",
    "350 335 205 60 re f",
    "1 1 1 rg",
    "BT",
    "/F1 9 Tf",
    "365 375 Td",
    `(${escapePdfText("TOTAL RECEIVED & CREDITED:")}) Tj`,
    "/F2 16 Tf",
    "0.91 0.63 0.39 rg", // Gold
    "0 -22 Td",
    `(${escapePdfText(amountStr)}) Tj`,
    "ET",

    // Authorized Seal Box
    "0.96 0.97 0.98 rg",
    "40 310 250 85 re f",
    "0.85 0.88 0.91 RG",
    "40 310 250 85 re s",
    "BT",
    "/F2 9 Tf",
    "50 378 Td",
    `(${escapePdfText(`FOR ${COMPANY_LEGAL.companyName}`)}) Tj`,
    "/F2 11 Tf",
    "0.02 0.47 0.34 rg",
    "0 -22 Td",
    `(${escapePdfText("/s/ Accounts & Treasury Department")}) Tj`,
    "/F1 8.5 Tf",
    "0.3 0.35 0.4 rg",
    "0 -14 Td",
    `(${escapePdfText(hasCompanyGst ? "Certified GST Tax Invoice" : "Official Commercial Invoice / Bill of Supply")}) Tj`,
    "0 -11 Td",
    `(${escapePdfText(`MSME: ${COMPANY_LEGAL.msmeUdyamNumber} • Date: ${dateStr}`)}) Tj`,
    "ET",

    // Footer
    "0.6 0.65 0.7 rg",
    "BT",
    "/F1 8 Tf",
    "90 50 Td",
    `(${escapePdfText(`Official Payment Receipt • ${COMPANY_LEGAL.companyName} (${COMPANY_LEGAL.msmeUdyamNumber}) • Ref: ${invNumber}`)}) Tj`,
    "ET",
  ];

  const streamContent = streamLines.join("\n");
  const streamLength = Buffer.byteLength(streamContent, "utf8");

  // Construct PDF objects
  const objects: string[] = [];

  // Object 1: Catalog
  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj");

  // Object 2: Pages
  objects.push("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj");

  // Object 3: Page (A4 dimensions: 595.28 x 841.89)
  objects.push(
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>\nendobj"
  );

  // Object 4: Content Stream
  objects.push(`4 0 obj\n<< /Length ${streamLength} >>\nstream\n${streamContent}\nendstream\nendobj`);

  // Object 5: Standard Helvetica font
  objects.push("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj");

  // Object 6: Standard Helvetica-Bold font
  objects.push("6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj");

  // Assembly and XREF calculation
  let offset = 0;
  const header = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  offset += Buffer.byteLength(header, "utf8");

  const xrefEntries: string[] = ["0000000000 65535 f "];
  let body = "";

  for (let i = 0; i < objects.length; i++) {
    xrefEntries.push(String(offset).padStart(10, "0") + " 00000 n ");
    const objStr = objects[i] + "\n";
    body += objStr;
    offset += Buffer.byteLength(objStr, "utf8");
  }

  const xrefOffset = offset;
  const xrefStr = `xref\n0 ${xrefEntries.length}\n` + xrefEntries.join("\n") + "\n";
  const trailer = `trailer\n<< /Size ${xrefEntries.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(header + body + xrefStr + trailer, "utf8");
}
