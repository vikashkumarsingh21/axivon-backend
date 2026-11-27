import fs from "fs";
import path from "path";
import { ContractMergeData } from "@/lib/contract-templates/standard-service-agreement";
import { COMPANY_LEGAL } from "@/config/companyLegal";

/**
 * Escapes characters for PDF stream string literal syntax (parenthesized strings).
 */
function escapePdfText(text: string): string {
  return (text || "")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " "); // Printable ASCII & Latin-1 only
}

/**
 * Extracts dimensions from standard JPEG binary buffer.
 */
function getJpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  try {
    if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
      return null;
    }
    let offset = 2;
    while (offset < buffer.length) {
      if (buffer[offset] !== 0xff) break;
      const marker = buffer[offset + 1];
      // SOF0 (0xC0) or SOF2 (0xC2) marks start of frame
      if (marker === 0xc0 || marker === 0xc2) {
        return {
          height: buffer.readUInt16BE(offset + 5),
          width: buffer.readUInt16BE(offset + 7),
        };
      }
      offset += 2 + buffer.readUInt16BE(offset + 2);
    }
  } catch {
    // Graceful fallback
  }
  return null;
}

/**
 * Generates an executive, human-designed Master Software Services Agreement PDF.
 * Follows strict light editorial styling with legal-tech compliance:
 * - Crisp white paper, deep typography, muted purple (#6D28D9) accent rules
 * - Verified MSME Udyam Registration (UDYAM-BR-37-0082493) and Bihar registered office
 * - Dual signature block with embedded founder signature and official stamp seal
 * - 100% pure TypeScript vector PDF-1.4 binary, zero serverless runtime issues.
 */
export function generateContractPdfBuffer(data: ContractMergeData): Buffer {
  const contractNum = data.contractNumber || "AXV-CNT-001";
  const dateStr = data.date || new Date().toISOString().split("T")[0];
  const clientName = data.clientName || "Valued Client";
  const companyName = data.clientCompany ? data.clientCompany : "Direct Client";
  const projectTitle = data.projectTitle || "Software Engineering Services";
  const serviceType = data.serviceType || "Custom Software Development";
  const amountStr =
    typeof data.amount === "number"
      ? `${data.currency || "INR"} ${data.amount.toLocaleString("en-IN")}`
      : `${data.currency || "INR"} ${data.amount}`;
  const startDate = data.startDate || "Upon agreement execution";
  const dueDate = data.dueDate || "As scheduled in development milestones";
  const paymentTerms =
    data.paymentTerms || "40% Advance Upon Signing, 40% Milestone 1 Acceptance, 20% Final UAT Sign-off.";
  const scopeSummary =
    data.scope ||
    "Full-stack software engineering, scalable cloud architecture, UI/UX implementation, automated testing, and technical deployment.";
  const signedStatus = data.signedAt
    ? `DIGITALLY SIGNED by ${data.signerName || clientName} on ${data.signedAt}`
    : "[ PENDING CLIENT SIGNATURE ]";

  // Check and load official images for legal execution block
  let sealBuffer: Buffer | null = null;
  let sealDims: { width: number; height: number } | null = null;
  let sigBuffer: Buffer | null = null;
  let sigDims: { width: number; height: number } | null = null;

  try {
    const sealPath = path.join(process.cwd(), "public", "assets", "legal", "company-seal.png");
    if (fs.existsSync(sealPath)) {
      const buf = fs.readFileSync(sealPath);
      const dims = getJpegDimensions(buf);
      if (dims) {
        sealBuffer = buf;
        sealDims = dims;
      }
    }
  } catch {
    // fallback
  }

  try {
    const sigPath = path.join(process.cwd(), "public", "assets", "legal", "founder-signature.png");
    if (fs.existsSync(sigPath)) {
      const buf = fs.readFileSync(sigPath);
      const dims = getJpegDimensions(buf);
      if (dims) {
        sigBuffer = buf;
        sigDims = dims;
      }
    }
  } catch {
    // fallback
  }

  // PDF Page Stream Content (Points: 595.28 x 841.89 = A4)
  const streamLines: string[] = [
    // Background: Crisp white
    "1 1 1 rg",
    "0 0 595.28 841.89 re f",

    // Top purple accent header stripe (#6D28D9 = 0.427 0.157 0.851)
    "0.427 0.157 0.851 rg",
    "0 836.89 595.28 5 re f",

    // --- LETTERHEAD HEADER ---
    // Left side: Company Brand
    "0.06 0.09 0.16 rg", // Deep dark slate
    "BT",
    "/F2 15 Tf",
    "40 812 Td",
    `(${escapePdfText(COMPANY_LEGAL.companyName)}) Tj`,
    "/F2 7.5 Tf",
    "0.427 0.157 0.851 rg",
    "0 -11 Td",
    `(${escapePdfText("SOFTWARE ENGINEERING & DIGITAL PLATFORM SOLUTIONS")}) Tj`,
    "ET",

    // Right side: Legal & Regulatory Details
    "0.25 0.3 0.35 rg",
    "BT",
    "/F2 7.5 Tf",
    "310 814 Td",
    `(${escapePdfText(`MSME REGISTRATION NO: ${COMPANY_LEGAL.msmeUdyamNumber}`)}) Tj`,
    "/F1 7 Tf",
    "0.35 0.4 0.45 rg",
    "0 -10 Td",
    `(${escapePdfText("Reg. Office: 0258, Repura Main Highway, Lalganj, Vaishali, Bihar - 844121")}) Tj`,
    "0 -9 Td",
    `(${escapePdfText("Web: https://axivontech.in   |   Contact: info@axivontech.in")}) Tj`,
    "ET",

    // Thin hairline separator rule (#6D28D9)
    "0.427 0.157 0.851 RG",
    "0.75 w",
    "40 778 m 555.28 778 l S",

    // --- AGREEMENT TITLE & REFERENCE ---
    "0.06 0.09 0.16 rg",
    "BT",
    "/F2 13 Tf",
    "40 758 Td",
    `(${escapePdfText("MASTER SOFTWARE SERVICES AGREEMENT")}) Tj`,
    "ET",

    "0.96 0.96 0.98 rg",
    "350 750 205.28 20 re f",
    "0.85 0.88 0.91 RG",
    "0.5 w",
    "350 750 205.28 20 re s",
    "0.2 0.25 0.3 rg",
    "BT",
    "/F2 7.5 Tf",
    "358 757 Td",
    `(${escapePdfText(`REF: ${contractNum}   |   DATE: ${dateStr}`)}) Tj`,
    "ET",

    // --- SECTION 1: PARTIES TO THE AGREEMENT ---
    "0.06 0.09 0.16 rg",
    "BT",
    "/F2 9.5 Tf",
    "40 732 Td",
    `(${escapePdfText("1. PARTIES TO THE AGREEMENT")}) Tj`,
    "ET",

    // Service Provider Box
    "0.98 0.98 0.99 rg",
    "40 662 250 62 re f",
    "0.85 0.88 0.91 RG",
    "0.5 w",
    "40 662 250 62 re s",
    "0.427 0.157 0.851 rg",
    "BT",
    "/F2 7.5 Tf",
    "48 712 Td",
    `(${escapePdfText("SERVICE PROVIDER (AGENCY)")}) Tj`,
    "0.1 0.15 0.2 rg",
    "/F2 8.5 Tf",
    "0 -12 Td",
    `(${escapePdfText(COMPANY_LEGAL.companyName)}) Tj`,
    "/F1 7.5 Tf",
    "0.3 0.35 0.4 rg",
    "0 -10 Td",
    `(${escapePdfText(`MSME Udyam: ${COMPANY_LEGAL.msmeUdyamNumber}`)}) Tj`,
    "0 -9 Td",
    `(${escapePdfText("Lalganj, District Vaishali, Bihar - 844121, India")}) Tj`,
    "0 -9 Td",
    `(${escapePdfText("Email: info@axivontech.in   |   Phone: +91 9473263768")}) Tj`,
    "ET",

    // Client Box
    "0.98 0.98 0.99 rg",
    "305 662 250 62 re f",
    "0.85 0.88 0.91 RG",
    "0.5 w",
    "305 662 250 62 re s",
    "0.427 0.157 0.851 rg",
    "BT",
    "/F2 7.5 Tf",
    "313 712 Td",
    `(${escapePdfText("CUSTOMER (CLIENT)")}) Tj`,
    "0.1 0.15 0.2 rg",
    "/F2 8.5 Tf",
    "0 -12 Td",
    `(${escapePdfText(`${clientName.slice(0, 36)} (${companyName.slice(0, 24)})`)}) Tj`,
    "/F1 7.5 Tf",
    "0.3 0.35 0.4 rg",
    "0 -10 Td",
    `(${escapePdfText(`Email: ${data.clientEmail.slice(0, 38)}`)}) Tj`,
    "0 -9 Td",
    `(${escapePdfText(`Phone: ${data.clientPhone || "Not specified"}`)}) Tj`,
    "0 -9 Td",
    `(${escapePdfText(data.clientGst ? `GSTIN: ${data.clientGst}` : data.clientAddress ? data.clientAddress.slice(0, 42) : "Direct Commercial Engagement")}) Tj`,
    "ET",

    // --- SECTION 2: SCHEDULE A: PROJECT SPECIFICATIONS ---
    "0.06 0.09 0.16 rg",
    "BT",
    "/F2 9.5 Tf",
    "40 642 Td",
    `(${escapePdfText("2. SCHEDULE A: PROJECT SPECIFICATIONS & COMMERCIALS")}) Tj`,
    "ET",

    // Table container
    "0.99 0.99 1.0 rg",
    "40 500 515.28 134 re f",
    "0.85 0.88 0.91 RG",
    "0.5 w",
    "40 500 515.28 134 re s",

    // Row dividers
    "40 607 m 555.28 607 l s",
    "40 580 m 555.28 580 l s",
    "40 553 m 555.28 553 l s",
    "40 526 m 555.28 526 l s",

    // Row 1: Title
    "0.25 0.3 0.35 rg",
    "BT",
    "/F2 8 Tf",
    "50 618 Td",
    `(${escapePdfText("Project Title:")}) Tj`,
    "/F2 8.5 Tf",
    "0.06 0.09 0.16 rg",
    "110 0 Td",
    `(${escapePdfText(projectTitle.slice(0, 68))}) Tj`,
    "ET",

    // Row 2: Service & Scope
    "0.25 0.3 0.35 rg",
    "BT",
    "/F2 8 Tf",
    "50 591 Td",
    `(${escapePdfText("Service Stream:")}) Tj`,
    "/F1 8 Tf",
    "0.15 0.2 0.25 rg",
    "110 0 Td",
    `(${escapePdfText(`${serviceType} — ${scopeSummary.slice(0, 65)}`)}) Tj`,
    "ET",

    // Row 3: Total Value
    "0.25 0.3 0.35 rg",
    "BT",
    "/F2 8 Tf",
    "50 564 Td",
    `(${escapePdfText("Total Consideration:")}) Tj`,
    "/F2 9.5 Tf",
    "0.02 0.47 0.34 rg", // Emerald bold
    "110 0 Td",
    `(${escapePdfText(amountStr)}) Tj`,
    "/F1 7.5 Tf",
    "0.4 0.45 0.5 rg",
    "120 0 Td",
    `(${escapePdfText("(Applicable taxes inclusive / bill of supply)")}) Tj`,
    "ET",

    // Row 4: Timeline
    "0.25 0.3 0.35 rg",
    "BT",
    "/F2 8 Tf",
    "50 537 Td",
    `(${escapePdfText("Delivery Timeline:")}) Tj`,
    "/F1 8 Tf",
    "0.15 0.2 0.25 rg",
    "110 0 Td",
    `(${escapePdfText(`Kickoff: ${startDate}   |   Target Acceptance: ${dueDate}`)}) Tj`,
    "ET",

    // Row 5: Payment Terms
    "0.25 0.3 0.35 rg",
    "BT",
    "/F2 8 Tf",
    "50 510 Td",
    `(${escapePdfText("Payment Schedule:")}) Tj`,
    "/F1 8 Tf",
    "0.15 0.2 0.25 rg",
    "110 0 Td",
    `(${escapePdfText(paymentTerms.slice(0, 78))}) Tj`,
    "ET",

    // --- SECTION 3: SCHEDULE B: TERMS & CONDITIONS ---
    "0.06 0.09 0.16 rg",
    "BT",
    "/F2 9.5 Tf",
    "40 480 Td",
    `(${escapePdfText("3. SCHEDULE B: TERMS & CONDITIONS")}) Tj`,

    // 3.1 IP Rights
    "/F2 7.5 Tf",
    "0.427 0.157 0.851 rg",
    "0 -14 Td",
    `(${escapePdfText("3.1 Intellectual Property & Ownership:")}) Tj`,
    "/F1 7.5 Tf",
    "0.2 0.25 0.3 rg",
    "0 -9 Td",
    `(${escapePdfText("Upon settlement of contracted consideration, all custom code, assets, and design deliverables transfer exclusively to Customer.")}) Tj`,
    "0 -8.5 Td",
    `(${escapePdfText("Agency retains underlying rights to standard developer frameworks, pre-existing libraries, and reusable engineering tooling.")}) Tj`,

    // 3.2 Confidentiality
    "/F2 7.5 Tf",
    "0.427 0.157 0.851 rg",
    "0 -13 Td",
    `(${escapePdfText("3.2 Confidentiality & Non-Disclosure:")}) Tj`,
    "/F1 7.5 Tf",
    "0.2 0.25 0.3 rg",
    "0 -9 Td",
    `(${escapePdfText("Both parties shall maintain strict confidentiality regarding source code, API keys, commercial terms, proprietary data, and workflows.")}) Tj`,

    // 3.3 Timeline & UAT
    "/F2 7.5 Tf",
    "0.427 0.157 0.851 rg",
    "0 -13 Td",
    `(${escapePdfText("3.3 Timeline, Deliverables & UAT Sign-Off:")}) Tj`,
    "/F1 7.5 Tf",
    "0.2 0.25 0.3 rg",
    "0 -9 Td",
    `(${escapePdfText("Deliverables undergo User Acceptance Testing (UAT) per sprint. Customer shall review and provide acceptance or feedback within 7 business days.")}) Tj`,

    // 3.4 Termination & Governing Law
    "/F2 7.5 Tf",
    "0.427 0.157 0.851 rg",
    "0 -13 Td",
    `(${escapePdfText("3.4 Termination & Governing Law (Jurisdiction):")}) Tj`,
    "/F1 7.5 Tf",
    "0.2 0.25 0.3 rg",
    "0 -9 Td",
    `(${escapePdfText(`This Agreement is governed by the laws of India. Legal disputes shall be subject to exclusive jurisdiction of the Courts of ${COMPANY_LEGAL.jurisdiction.city}, ${COMPANY_LEGAL.jurisdiction.state}, India.`)}) Tj`,
    "ET",

    // --- SECTION 4: EXECUTION & DIGITAL ACCEPTANCE (DUAL SIGNATURE & OFFICIAL SEAL) ---
    "0.06 0.09 0.16 rg",
    "BT",
    "/F2 9.5 Tf",
    "40 318 Td",
    `(${escapePdfText("4. DUAL SIGNATURE & OFFICIAL SEAL BLOCK")}) Tj`,
    "ET",

    // Left Box: Agency Signatory & Seal
    "0.98 0.98 0.99 rg",
    "40 185 250 125 re f",
    "0.85 0.88 0.91 RG",
    "0.5 w",
    "40 185 250 125 re s",

    // Header inside Left Box
    "0.427 0.157 0.851 rg",
    "BT",
    "/F2 7.5 Tf",
    "48 296 Td",
    `(${escapePdfText("FOR: AXIVON TECHNOLOGIES (SERVICE PROVIDER)")}) Tj`,
    "ET",
  ];

  // Draw Signature & Seal Images if available
  if (sigBuffer && sealBuffer) {
    // Both images available:
    // Place signature at (x=48, y=228, w=85, h=45)
    // Place official seal stamp slightly overlapping to the right at (x=160, y=215, w=65, h=65)
    streamLines.push(
      "q",
      "85 0 0 45 48 238 cm",
      "/Sig Do",
      "Q",
      "q",
      "68 0 0 68 185 224 cm",
      "/Seal Do",
      "Q"
    );
  } else if (sigBuffer) {
    // Only signature available
    streamLines.push(
      "q",
      "100 0 0 52 48 234 cm",
      "/Sig Do",
      "Q"
    );
  } else {
    // Fallback: Clean executive placeholder box
    streamLines.push(
      "0.92 0.94 0.97 rg",
      "48 238 130 46 re f",
      "0.75 0.8 0.88 RG",
      "0.5 w",
      "48 238 130 46 re s",
      "0.02 0.47 0.34 rg",
      "BT",
      "/F2 8 Tf",
      "54 262 Td",
      `(${escapePdfText("/s/ Vikas Kumar")}) Tj`,
      "/F1 7 Tf",
      "0.35 0.4 0.45 rg",
      "0 -10 Td",
      `(${escapePdfText("[ Official Signature on File ]")}) Tj`,
      "ET"
    );
  }

  // Provider text below signature & seal
  streamLines.push(
    "0.06 0.09 0.16 rg",
    "BT",
    "/F2 8.5 Tf",
    "48 214 Td",
    `(${escapePdfText(COMPANY_LEGAL.authorizedSignatory.fullTitle)}) Tj`,
    "/F1 7.5 Tf",
    "0.3 0.35 0.4 rg",
    "0 -10 Td",
    `(${escapePdfText(`MSME Udyam Registration: ${COMPANY_LEGAL.msmeUdyamNumber}`)}) Tj`,
    "0 -9 Td",
    `(${escapePdfText(`Authorized Signatory  |  Date: ${dateStr}`)}) Tj`,
    "ET"
  );

  // Right Box: Customer Signatory
  streamLines.push(
    "0.98 0.98 0.99 rg",
    "305 185 250 125 re f",
    "0.85 0.88 0.91 RG",
    "0.5 w",
    "305 185 250 125 re s",
    "0.427 0.157 0.851 rg",
    "BT",
    "/F2 7.5 Tf",
    "313 296 Td",
    `(${escapePdfText(`FOR: ${companyName.toUpperCase().slice(0, 32)} (CUSTOMER)`)}) Tj`,
    "ET"
  );

  if (data.signedAt) {
    // Digital signature confirmed box
    streamLines.push(
      "0.9 0.98 0.94 rg",
      "313 238 234 46 re f",
      "0.2 0.7 0.4 RG",
      "0.5 w",
      "313 238 234 46 re s",
      "0.02 0.47 0.34 rg",
      "BT",
      "/F2 8 Tf",
      "320 264 Td",
      `(${escapePdfText(`/s/ ${data.signerName || clientName}`)}) Tj`,
      "/F1 7 Tf",
      "0.15 0.5 0.3 rg",
      "0 -10 Td",
      `(${escapePdfText(`Digitally Executed: ${data.signedAt}`)}) Tj`,
      "ET"
    );
  } else {
    // Signature Line awaiting physical or digital execution
    streamLines.push(
      "0.7 0.75 0.8 RG",
      "0.75 w",
      "313 248 m 480 248 l S",
      "0.6 0.65 0.7 rg",
      "BT",
      "/F1 7.5 Tf",
      "313 238 Td",
      `(${escapePdfText("[ Authorized Signatory Signature Line ]")}) Tj`,
      "ET"
    );
  }

  streamLines.push(
    "0.06 0.09 0.16 rg",
    "BT",
    "/F2 8.5 Tf",
    "313 214 Td",
    `(${escapePdfText(`Name: ${data.signerName || clientName}`)}) Tj`,
    "/F1 7.5 Tf",
    "0.3 0.35 0.4 rg",
    "0 -10 Td",
    `(${escapePdfText(`Entity: ${companyName}`)}) Tj`,
    "0 -9 Td",
    `(${escapePdfText(`Status: ${data.signedAt ? "Executed" : "Awaiting Client Execution"}  |  ${data.signedAt || dateStr}`)}) Tj`,
    "ET"
  );

  // --- FOOTER ON EVERY PAGE ---
  streamLines.push(
    "0.85 0.88 0.91 RG",
    "0.5 w",
    "40 38 m 555.28 38 l S",
    "0.4 0.45 0.5 rg",
    "BT",
    "/F1 7 Tf",
    "40 26 Td",
    `(${escapePdfText(`Confidential Master Services Agreement • AXIVON TECHNOLOGIES • MSME: ${COMPANY_LEGAL.msmeUdyamNumber}`)}) Tj`,
    "/F2 7 Tf",
    "390 0 Td",
    `(${escapePdfText("Page 1 of 1")}) Tj`,
    "ET"
  );

  const streamContent = streamLines.join("\n");
  const streamLength = Buffer.byteLength(streamContent, "utf8");

  // Construct PDF objects
  const objects: { num: number; content: string | Buffer }[] = [];
  let nextObjNum = 1;

  // Object 1: Catalog
  const catalogObjNum = nextObjNum++;
  // Object 2: Pages
  const pagesObjNum = nextObjNum++;
  // Object 3: Page
  const pageObjNum = nextObjNum++;
  // Object 4: Content Stream
  const streamObjNum = nextObjNum++;
  // Object 5: Helvetica
  const f1ObjNum = nextObjNum++;
  // Object 6: Helvetica-Bold
  const f2ObjNum = nextObjNum++;

  let sealObjNum: number | null = null;
  if (sealBuffer && sealDims) {
    sealObjNum = nextObjNum++;
  }

  let sigObjNum: number | null = null;
  if (sigBuffer && sigDims) {
    sigObjNum = nextObjNum++;
  }

  // Assemble Resource Dict
  let xObjectEntries = "";
  if (sealObjNum) xObjectEntries += `/Seal ${sealObjNum} 0 R `;
  if (sigObjNum) xObjectEntries += `/Sig ${sigObjNum} 0 R `;

  const resourcesDict = `<< /Font << /F1 ${f1ObjNum} 0 R /F2 ${f2ObjNum} 0 R >> ${
    xObjectEntries ? `/XObject << ${xObjectEntries}>>` : ""
  } >>`;

  objects.push({
    num: catalogObjNum,
    content: `${catalogObjNum} 0 obj\n<< /Type /Catalog /Pages ${pagesObjNum} 0 R >>\nendobj`,
  });

  objects.push({
    num: pagesObjNum,
    content: `${pagesObjNum} 0 obj\n<< /Type /Pages /Kids [${pageObjNum} 0 R] /Count 1 >>\nendobj`,
  });

  objects.push({
    num: pageObjNum,
    content: `${pageObjNum} 0 obj\n<< /Type /Page /Parent ${pagesObjNum} 0 R /MediaBox [0 0 595.28 841.89] /Contents ${streamObjNum} 0 R /Resources ${resourcesDict} >>\nendobj`,
  });

  objects.push({
    num: streamObjNum,
    content: `${streamObjNum} 0 obj\n<< /Length ${streamLength} >>\nstream\n${streamContent}\nendstream\nendobj`,
  });

  objects.push({
    num: f1ObjNum,
    content: `${f1ObjNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj`,
  });

  objects.push({
    num: f2ObjNum,
    content: `${f2ObjNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj`,
  });

  if (sealBuffer && sealDims && sealObjNum) {
    const headerStr = `${sealObjNum} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${sealDims.width} /Height ${sealDims.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${sealBuffer.length} >>\nstream\n`;
    const footerStr = `\nendstream\nendobj`;
    objects.push({
      num: sealObjNum,
      content: Buffer.concat([Buffer.from(headerStr, "utf8"), sealBuffer, Buffer.from(footerStr, "utf8")]),
    });
  }

  if (sigBuffer && sigDims && sigObjNum) {
    const headerStr = `${sigObjNum} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${sigDims.width} /Height ${sigDims.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${sigBuffer.length} >>\nstream\n`;
    const footerStr = `\nendstream\nendobj`;
    objects.push({
      num: sigObjNum,
      content: Buffer.concat([Buffer.from(headerStr, "utf8"), sigBuffer, Buffer.from(footerStr, "utf8")]),
    });
  }

  // Binary PDF assembly and xref offsets
  let offset = 0;
  const pdfHeader = Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "utf8");
  offset += pdfHeader.length;

  const xrefEntries: string[] = ["0000000000 65535 f "];
  const binaryParts: Buffer[] = [pdfHeader];

  for (let i = 0; i < objects.length; i++) {
    xrefEntries.push(String(offset).padStart(10, "0") + " 00000 n ");
    const item = objects[i];
    const chunk = typeof item.content === "string" ? Buffer.from(item.content + "\n", "utf8") : Buffer.concat([item.content, Buffer.from("\n", "utf8")]);
    binaryParts.push(chunk);
    offset += chunk.length;
  }

  const xrefOffset = offset;
  const xrefStr = `xref\n0 ${xrefEntries.length}\n` + xrefEntries.join("\n") + "\n";
  const trailer = `trailer\n<< /Size ${xrefEntries.length} /Root ${catalogObjNum} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  binaryParts.push(Buffer.from(xrefStr + trailer, "utf8"));
  return Buffer.concat(binaryParts);
}
