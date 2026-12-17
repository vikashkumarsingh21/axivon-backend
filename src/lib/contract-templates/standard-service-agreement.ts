export interface ContractMergeData {
  contractNumber: string;
  date: string;
  clientName: string;
  clientCompany?: string | null;
  clientEmail: string;
  clientPhone: string;
  clientAddress?: string | null;
  clientGst?: string | null;
  projectTitle: string;
  serviceType: string;
  amount: number | string;
  currency: string;
  scope: string;
  startDate?: string | null;
  dueDate?: string | null;
  paymentTerms?: string | null;
  paymentRequestId?: string;
  timeline?: string | null;
  advanceAmount?: number | null;
  milestones?: { title: string; targetDate?: string; amount?: number; percentage?: number }[];
  agencyName?: string;
  agencyAddress?: string;
  agencyEmail?: string;
  agencyPhone?: string;
  signUrl?: string;
  signerName?: string | null;
  signedAt?: string | null;
}

export const DEFAULT_CONTRACT_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Master Services Agreement — {{contractNumber}}</title>
  <style>
    @page {
      size: A4;
      margin: 20mm;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #111827;
      background: #ffffff;
      line-height: 1.6;
      font-size: 13px;
      margin: 0;
      padding: 0;
    }
    .header {
      border-bottom: 2px solid #e5e7eb;
      padding-bottom: 20px;
      margin-bottom: 25px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
    }
    .logo-container {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .brand-title {
      font-size: 20px;
      font-weight: 800;
      letter-spacing: -0.5px;
      color: #0f172a;
      margin: 0;
    }
    .brand-subtitle {
      font-size: 11px;
      color: #64748b;
      margin: 2px 0 0 0;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .doc-meta {
      text-align: right;
    }
    .contract-badge {
      display: inline-block;
      background: #f1f5f9;
      color: #0f172a;
      border: 1px solid #cbd5e1;
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 4px;
      margin-bottom: 5px;
      font-family: monospace;
    }
    .parties-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 20px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 16px;
      margin-bottom: 25px;
    }
    .party-col h4 {
      margin: 0 0 8px 0;
      font-size: 11px;
      text-transform: uppercase;
      color: #64748b;
      letter-spacing: 0.5px;
    }
    .party-col p {
      margin: 2px 0;
      font-size: 12px;
      color: #1e293b;
    }
    .party-col .strong {
      font-weight: 700;
      font-size: 13px;
    }
    .section-title {
      font-size: 14px;
      font-weight: 700;
      color: #0f172a;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 6px;
      margin-top: 25px;
      margin-bottom: 12px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .details-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 20px;
    }
    .details-table th, .details-table td {
      border: 1px solid #e2e8f0;
      padding: 8px 12px;
      text-align: left;
      font-size: 12px;
    }
    .details-table th {
      background: #f8fafc;
      color: #475569;
      font-weight: 600;
      width: 30%;
    }
    .clause {
      margin-bottom: 14px;
      color: #334155;
      font-size: 12px;
    }
    .clause p {
      margin: 4px 0;
    }
    .clause-num {
      font-weight: 700;
      color: #0f172a;
    }
    .signatures-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 30px;
      margin-top: 40px;
      padding-top: 20px;
      border-top: 2px solid #e2e8f0;
    }
    .sig-box {
      border: 1px dashed #cbd5e1;
      border-radius: 6px;
      padding: 16px;
      background: #fafafa;
    }
    .sig-line {
      height: 40px;
      border-bottom: 1px solid #475569;
      margin-bottom: 8px;
      display: flex;
      align-items: flex-end;
      padding-bottom: 4px;
      font-family: "Courier New", Courier, monospace;
      font-size: 15px;
      color: #047857;
      font-weight: bold;
    }
    .footer {
      margin-top: 40px;
      border-top: 1px solid #e2e8f0;
      padding-top: 12px;
      font-size: 10px;
      color: #94a3b8;
      text-align: center;
    }
  </style>
</head>
<body>

  <div class="header">
    <div class="logo-container">
      <div>
        <h1 class="brand-title">{{agencyName}}</h1>
        <p class="brand-subtitle">Software Engineering & Digital Solutions</p>
      </div>
    </div>
    <div class="doc-meta">
      <div class="contract-badge">REF: {{contractNumber}}</div>
      <div style="font-size: 11px; color: #64748b;">Effective Date: {{date}}</div>
    </div>
  </div>

  <h2 style="font-size: 18px; font-weight: 800; text-align: center; margin: 0 0 20px 0; color: #0f172a; text-transform: uppercase;">
    Master Software Services Agreement
  </h2>

  <div class="parties-grid">
    <div class="party-col">
      <h4>Service Provider ("Agency")</h4>
      <p class="strong">{{agencyName}}</p>
      <p>{{agencyAddress}}</p>
      <p>Email: {{agencyEmail}}</p>
      <p>Phone: {{agencyPhone}}</p>
    </div>
    <div class="party-col">
      <h4>Client ("Customer")</h4>
      <p class="strong">{{clientName}}</p>
      <p>{{clientCompany}}</p>
      <p>Email: {{clientEmail}}</p>
      <p>Phone: {{clientPhone}}</p>
      <p>{{clientAddress}}</p>
      <p>{{clientGst}}</p>
    </div>
  </div>

  <div class="section-title">Schedule A: Project Scope & Deliverables</div>
  <table class="details-table">
    <tr>
      <th>Project Title</th>
      <td style="font-weight: 700; color: #0f172a;">{{projectTitle}}</td>
    </tr>
    <tr>
      <th>Service Domain</th>
      <td>{{serviceType}}</td>
    </tr>
    <tr>
      <th>Scope of Work</th>
      <td>{{scope}}</td>
    </tr>
    <tr>
      <th>Timeline</th>
      <td>Start Date: {{startDate}} &nbsp;|&nbsp; Target Completion: {{dueDate}}</td>
    </tr>
    <tr>
      <th>Total Quoted Consideration</th>
      <td style="font-weight: 700; color: #047857; font-size: 14px;">{{currency}} {{amount}}</td>
    </tr>
    <tr>
      <th>Payment Terms</th>
      <td>{{paymentTerms}}</td>
    </tr>
  </table>

  <div class="section-title">Schedule B: Terms & Conditions</div>

  <div class="clause">
    <span class="clause-num">1. Services & Deliverables:</span>
    <p>Agency agrees to perform software engineering, architecture, design, and deployment services as outlined in Schedule A in a professional and workmanlike manner.</p>
  </div>

  <div class="clause">
    <span class="clause-num">2. Intellectual Property Rights:</span>
    <p>Upon full payment of all fees due hereunder, all custom source code, documentation, and specific design assets created exclusively for Client shall transfer to Client. Agency retains ownership of proprietary libraries, pre-existing frameworks, and reusable developer tooling.</p>
  </div>

  <div class="clause">
    <span class="clause-num">3. Confidentiality & Non-Disclosure:</span>
    <p>Both parties agree to treat all business specifications, proprietary algorithms, financial figures, customer data, and source code disclosed during the engagement as strictly confidential.</p>
  </div>

  <div class="clause">
    <span class="clause-num">4. Invoicing & Payment Terms:</span>
    <p>All payments shall be remitted as per Schedule A. Late payments exceeding 15 business days may result in a temporary suspension of active engineering deployments.</p>
  </div>

  <div class="clause">
    <span class="clause-num">5. Governing Law & Jurisdiction:</span>
    <p>This Agreement shall be governed by and construed in accordance with the laws of the Republic of India. Any disputes arising hereunder shall be subject to the exclusive jurisdiction of the competent courts in India.</p>
  </div>

  <div class="signatures-grid">
    <div class="sig-box">
      <div style="font-size: 11px; font-weight: 700; color: #475569; margin-bottom: 8px; text-transform: uppercase;">
        Authorized Signatory — Agency
      </div>
      <div class="sig-line">
        /s/ Vikash Kumar (CEO)
      </div>
      <p style="margin: 2px 0; font-size: 11px; font-weight: 600;">Axivon Technologies</p>
      <p style="margin: 2px 0; font-size: 10px; color: #64748b;">Date: {{date}}</p>
    </div>

    <div class="sig-box">
      <div style="font-size: 11px; font-weight: 700; color: #475569; margin-bottom: 8px; text-transform: uppercase;">
        Authorized Signatory — Client
      </div>
      <div class="sig-line">
        {{signerSignature}}
      </div>
      <p style="margin: 2px 0; font-size: 11px; font-weight: 600;">{{signerNameDisplay}}</p>
      <p style="margin: 2px 0; font-size: 10px; color: #64748b;">Date: {{signedAtDisplay}}</p>
    </div>
  </div>

  <div class="footer">
    This document constitutes an electronic contract. Generated and securely managed by Axivon Technologies Platform.
  </div>

</body>
</html>
`;

export function renderContractHtml(data: ContractMergeData): string {
  const agencyName = data.agencyName || "Axivon Technologies";
  const agencyAddress = data.agencyAddress || "Axivon Technologies, India";
  const agencyEmail = data.agencyEmail || "info@axivontech.in";
  const agencyPhone = data.agencyPhone || "+91 9473263768";
  const paymentTerms =
    data.paymentTerms ||
    "50% Advance Upon Signing, 30% Milestone Delivery (Alpha/Beta), 20% Upon Final UAT & Source Code Handover.";
  const signerSignature = data.signedAt ? `/s/ ${data.signerName || data.clientName}` : "[ Pending Signature ]";
  const signerNameDisplay = data.signedAt ? (data.signerName || data.clientName) : `${data.clientName} (${data.clientCompany || "Client"})`;
  const signedAtDisplay = data.signedAt ? data.signedAt : "Pending E-Sign / Upload";

  const replacements: Record<string, string> = {
    "{{contractNumber}}": data.contractNumber,
    "{{date}}": data.date,
    "{{clientName}}": data.clientName,
    "{{clientCompany}}": data.clientCompany ? `Company: ${data.clientCompany}` : "Independent Client",
    "{{clientEmail}}": data.clientEmail,
    "{{clientPhone}}": data.clientPhone,
    "{{clientAddress}}": data.clientAddress ? `Address: ${data.clientAddress}` : "",
    "{{clientGst}}": data.clientGst ? `GSTIN: ${data.clientGst}` : "",
    "{{projectTitle}}": data.projectTitle,
    "{{serviceType}}": data.serviceType,
    "{{amount}}": typeof data.amount === "number" ? data.amount.toLocaleString("en-IN") : String(data.amount),
    "{{currency}}": data.currency || "INR",
    "{{scope}}": data.scope || "Custom software engineering and deployment as per specifications.",
    "{{startDate}}": data.startDate || "Upon agreement execution",
    "{{dueDate}}": data.dueDate || "As mutually agreed in development sprint schedule",
    "{{paymentTerms}}": paymentTerms,
    "{{agencyName}}": agencyName,
    "{{agencyAddress}}": agencyAddress,
    "{{agencyEmail}}": agencyEmail,
    "{{agencyPhone}}": agencyPhone,
    "{{signUrl}}": data.signUrl || "#",
    "{{signerSignature}}": signerSignature,
    "{{signerNameDisplay}}": signerNameDisplay,
    "{{signedAtDisplay}}": signedAtDisplay,
  };

  let rendered = DEFAULT_CONTRACT_TEMPLATE;
  for (const [key, val] of Object.entries(replacements)) {
    rendered = rendered.split(key).join(val);
  }
  return rendered;
}
