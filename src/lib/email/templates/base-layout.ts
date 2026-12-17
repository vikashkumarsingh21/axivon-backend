import { COMPANY_LEGAL } from "../../../config/companyLegal";
/**
 * Axivon Technologies — Official Email Layout Engine
 * 
 * Generates responsive, accessible, mobile-first transactional HTML emails
 * and clean plain-text fallbacks.
 */

export interface BaseLayoutOptions {
  title: string;
  previewText?: string;
  badge?: { text: string; variant?: "emerald" | "amber" | "blue" | "red" | "gray" };
  greeting?: string;
  paragraphs: string[];
  detailsTable?: Array<{ label: string; value: string }>;
  highlightBox?: {
    title?: string;
    content: string;
    variant?: "info" | "success" | "warning" | "alert";
  };
  paymentCallout?: {
    title: string;
    amount?: string;
    reference?: string;
    description: string;
    buttonText: string;
    buttonUrl: string;
  };
  ctaButton?: {
    text: string;
    url: string;
    variant?: "primary" | "secondary";
  };
  securityNote?: string;
  referenceId?: string;
}

const BADGE_STYLES = {
  emerald: "background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0;",
  amber: "background: #fef3c7; color: #78350f; border: 1px solid #f59e0b;",
  blue: "background: #edf5f1; color: #18513c; border: 1px solid #c7dcd2;",
  red: "background: #fef2f2; color: #991b1b; border: 1px solid #fecaca;",
  gray: "background: #f5f5f4; color: #292524; border: 1px solid #d6d3d1;",
};

const BOX_STYLES = {
  info: "background: #f5f5f4; border: 1px solid #e7e5e4; border-left: 4px solid #292524; color: #1c1917;",
  success: "background: #f0fdf4; border: 1px solid #dcfce7; border-left: 4px solid #176144; color: #064e3b;",
  warning: "background: #fffbeb; border: 1px solid #fef3c7; border-left: 4px solid #b45309; color: #78350f;",
  alert: "background: #fef2f2; border: 1px solid #fee2e2; border-left: 4px solid #b91c1c; color: #7f1d1d;",
};

/**
 * Format a Date in Asia/Kolkata timezone with 12-hour AM/PM format.
 */
export function formatKolkataDateTime(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(date);
  } catch {
    return date.toISOString().replace("T", " ").slice(0, 19) + " IST";
  }
}

/**
 * Escapes HTML characters safely.
 */
export function escapeHtml(str: unknown): string {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function renderEmailHtml(options: BaseLayoutOptions): string {
  const currentYear = new Date().getFullYear();
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://axivontech.in";
  const badgeStyle = options.badge ? BADGE_STYLES[options.badge.variant || "gray"] : "";
  const boxStyle = options.highlightBox ? BOX_STYLES[options.highlightBox.variant || "info"] : "";

  const paragraphsHtml = options.paragraphs
    .map((p) => `<p style="margin: 0 0 16px; font-size: 15px; line-height: 1.65; color: #292524;">${p}</p>`)
    .join("");

  const detailsHtml = options.detailsTable && options.detailsTable.length > 0
    ? `
      <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 22px 0; background: #fafaf9; border: 1px solid #e7e5e4; border-radius: 8px; overflow: hidden;">
        <tbody>
          ${options.detailsTable
            .map(
              (row, idx) => `
            <tr style="border-bottom: ${idx === options.detailsTable!.length - 1 ? "none" : "1px solid #e7e5e4"};">
              <td style="padding: 11px 16px; color: #57534e; font-weight: 600; width: 36%; background: #f5f5f4;">${escapeHtml(row.label)}</td>
              <td style="padding: 11px 16px; color: #1c1917; font-weight: 500;">${row.value}</td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    `
    : "";

  const paymentCalloutHtml = options.paymentCallout
    ? `
      <table width="100%" cellpadding="0" cellspacing="0" style="margin: 24px 0; background: #fafaf9; border: 2px solid #176144; border-radius: 10px; overflow: hidden;">
        <tr>
          <td style="background: #141413; padding: 12px 20px; border-bottom: 1px solid #292524;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #e8a064;">
                  ${escapeHtml(options.paymentCallout.title)}
                </td>
                ${options.paymentCallout.reference ? `
                <td align="right" style="font-family: monospace; font-size: 11px; color: #d6d3d1;">
                  Ref: ${escapeHtml(options.paymentCallout.reference)}
                </td>` : ""}
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding: 20px;">
            ${options.paymentCallout.amount ? `
            <div style="margin: 0 0 8px;">
              <span style="display: block; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: #78716c;">Amount Payable Now</span>
              <span style="display: block; font-size: 24px; font-weight: 800; color: #176144; letter-spacing: -0.02em; margin-top: 2px;">${escapeHtml(options.paymentCallout.amount)}</span>
            </div>` : ""}
            <p style="margin: 0 0 18px; font-size: 14px; line-height: 1.55; color: #44403c;">
              ${escapeHtml(options.paymentCallout.description)}
            </p>
            <div style="text-align: left; margin: 0 0 12px;">
              <a href="${escapeHtml(options.paymentCallout.buttonUrl)}" target="_blank" rel="noopener noreferrer" style="background: #176144; color: #ffffff; text-decoration: none; padding: 13px 26px; border-radius: 8px; font-weight: 700; font-size: 15px; display: inline-block;">
                ${escapeHtml(options.paymentCallout.buttonText)} &rarr;
              </a>
            </div>
            <p style="margin: 0; font-size: 11px; color: #78716c; word-break: break-all;">
              Direct Razorpay Link: <a href="${escapeHtml(options.paymentCallout.buttonUrl)}" target="_blank" rel="noopener noreferrer" style="color: #176144; text-decoration: underline;">${escapeHtml(options.paymentCallout.buttonUrl)}</a>
            </p>
          </td>
        </tr>
      </table>
    `
    : "";

  const highlightBoxHtml = options.highlightBox
    ? `
      <div style="${boxStyle} padding: 14px 18px; border-radius: 6px; margin: 20px 0; font-size: 14px; line-height: 1.5;">
        ${options.highlightBox.title ? `<strong style="display: block; margin-bottom: 6px; font-size: 14px;">${escapeHtml(options.highlightBox.title)}</strong>` : ""}
        <div>${options.highlightBox.content}</div>
      </div>
    `
    : "";

  const ctaHtml = options.ctaButton
    ? `
      <div style="text-align: center; margin: 24px 0 20px;">
        <a href="${escapeHtml(options.ctaButton.url)}" target="_blank" rel="noopener noreferrer" style="background: ${options.ctaButton.variant === "secondary" ? "#292524" : "#176144"}; color: #ffffff; text-decoration: none; padding: 13px 28px; border-radius: 8px; font-weight: 600; font-size: 14px; display: inline-block;">
          ${escapeHtml(options.ctaButton.text)} &rarr;
        </a>
      </div>
    `
    : "";

  const securityNoteHtml = options.securityNote
    ? `
      <div style="background: #fafaf9; border: 1px solid #e7e5e4; padding: 12px 16px; border-radius: 6px; font-size: 12px; color: #57534e; line-height: 1.45; margin: 20px 0; word-break: break-all;">
        <strong>Reference Link:</strong> ${options.securityNote}
      </div>
    `
    : "";

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(options.title)}</title>
  ${options.previewText ? `<div style="display: none; max-height: 0px; overflow: hidden;">${escapeHtml(options.previewText)}</div>` : ""}
</head>
<body style="margin: 0; padding: 0; background-color: #f5f5f4; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f4; padding: 32px 16px;">
    <tr>
      <td align="center">
        <!-- Main Card Container -->
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; background-color: #ffffff; border: 1px solid #e7e5e4; border-radius: 12px; overflow: hidden;">
          <!-- Header Banner -->
          <tr>
            <td style="background-color: #141413; padding: 24px 28px; border-bottom: 3px solid #176144;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td>
                    <table cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td valign="middle" style="padding-right: 12px;">
                          <img src="${appUrl}/assets/logo/logo-white.png" alt="AxivonTech" height="32" style="display: block; height: 32px; width: auto; border: 0;" />
                        </td>
                        <td valign="middle">
                          <span style="font-size: 19px; font-weight: 800; color: #ffffff; letter-spacing: -0.5px; text-transform: uppercase; line-height: 1;">
                            Axivon<span style="color: #176144;">Tech</span>
                          </span>
                          <span style="display: block; font-size: 10px; color: #9ca3af; text-transform: uppercase; letter-spacing: 1px; margin-top: 2px;">
                            AXIVON TECHNOLOGIES • ENTERPRISE SOLUTIONS
                          </span>
                        </td>
                      </tr>
                    </table>
                  </td>
                  ${options.referenceId ? `
                  <td align="right" valign="middle">
                    <span style="display: inline-block; padding: 4px 10px; background: rgba(255, 255, 255, 0.1); border: 1px solid rgba(255, 255, 255, 0.15); border-radius: 4px; font-family: monospace; font-size: 12px; color: #e5e7eb;">
                      ${escapeHtml(options.referenceId)}
                    </span>
                  </td>` : ""}
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Content Body -->
          <tr>
            <td style="padding: 32px 28px;">
              <!-- Title & Badge -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom: 20px;">
                <tr>
                  <td>
                    <h1 style="margin: 0; font-size: 20px; font-weight: 700; color: #111827; line-height: 1.3;">
                      ${escapeHtml(options.title)}
                    </h1>
                  </td>
                  ${options.badge ? `
                  <td align="right" style="vertical-align: top;">
                    <span style="display: inline-block; padding: 4px 10px; border-radius: 9999px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; ${badgeStyle}">
                      ${escapeHtml(options.badge.text)}
                    </span>
                  </td>` : ""}
                </tr>
              </table>

              <!-- Greeting -->
              ${options.greeting ? `<p style="font-size: 15px; font-weight: 600; color: #111827; margin: 0 0 16px;">Hello ${escapeHtml(options.greeting)},</p>` : ""}

              <!-- Narrative Paragraphs -->
              ${paragraphsHtml}

              <!-- Details Table -->
              ${detailsHtml}

              <!-- Payment Callout Card -->
              ${paymentCalloutHtml}

              <!-- Highlight Callout Box -->
              ${highlightBoxHtml}

              <!-- Action Button -->
              ${ctaHtml}

              <!-- Security Notice -->
              ${securityNoteHtml}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #f9fafb; padding: 24px 28px; border-top: 1px solid #e5e7eb; font-size: 12px; color: #6b7280; line-height: 1.6;">
              <p style="margin: 0 0 6px; font-weight: 700; color: #111827; font-size: 13px;">
                AXIVON TECHNOLOGIES
              </p>
              ${COMPANY_LEGAL.msmeUdyamNumber?.trim() ? `<p style="margin:0 0 4px;font-size:11px;color:#4B5563;">Udyam ${COMPANY_LEGAL.msmeUdyamNumber.trim()}</p>` : ""}
              <p style="margin: 0 0 8px; font-size: 11px; color: #4B5563;">
                <strong>Website:</strong> <a href="https://axivontech.in" style="color: #176144; text-decoration: none;">https://axivontech.in</a> • <strong>Inquiries:</strong> <a href="mailto:info@axivontech.in" style="color: #176144; text-decoration: none;">info@axivontech.in</a>
              </p>
              <p style="margin: 0; font-size: 11px; color: #9ca3af;">
                This is an official automated transactional notification sent securely by Axivon Technologies. Please do not reply directly with passwords or sensitive authentication keys.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `.trim();
}

export function renderEmailPlainText(options: BaseLayoutOptions): string {
  const lines: string[] = [
    `======================================================`,
    `AXIVON TECHNOLOGIES — OFFICIAL TRANSACTIONAL NOTIFICATION`,
    `======================================================`,
    ``,
    options.title.toUpperCase(),
    options.referenceId ? `Reference ID: ${options.referenceId}` : ``,
    options.badge ? `Status: [${options.badge.text}]` : ``,
    ``,
    options.greeting ? `Hello ${options.greeting},` : ``,
    ``,
    ...options.paragraphs,
    ``,
  ];

  if (options.detailsTable && options.detailsTable.length > 0) {
    lines.push(`DETAILS:`);
    lines.push(`--------`);
    for (const row of options.detailsTable) {
      lines.push(`${row.label}: ${row.value.replace(/<[^>]*>/g, "")}`);
    }
    lines.push(``);
  }

  if (options.paymentCallout) {
    lines.push(`${options.paymentCallout.title.toUpperCase()}`);
    if (options.paymentCallout.reference) lines.push(`Reference: ${options.paymentCallout.reference}`);
    if (options.paymentCallout.amount) lines.push(`Amount Payable: ${options.paymentCallout.amount}`);
    lines.push(options.paymentCallout.description);
    lines.push(`${options.paymentCallout.buttonText}: ${options.paymentCallout.buttonUrl}`);
    lines.push(``);
  }

  if (options.highlightBox) {
    lines.push(`NOTICE:`);
    if (options.highlightBox.title) lines.push(`[${options.highlightBox.title}]`);
    lines.push(options.highlightBox.content.replace(/<[^>]*>/g, ""));
    lines.push(``);
  }

  if (options.ctaButton) {
    lines.push(`ACTION REQUIRED:`);
    lines.push(`${options.ctaButton.text}: ${options.ctaButton.url}`);
    lines.push(``);
  }

  if (options.securityNote) {
    lines.push(`SECURITY NOTICE: ${options.securityNote}`);
    lines.push(``);
  }

  lines.push(`------------------------------------------------------`);
  lines.push(`AXIVON TECHNOLOGIES`);
  if (COMPANY_LEGAL.msmeUdyamNumber?.trim()) lines.push(`Udyam ${COMPANY_LEGAL.msmeUdyamNumber.trim()}`);
  lines.push(`Website: https://axivontech.in • Inquiries: info@axivontech.in`);
  lines.push(`Date: ${formatKolkataDateTime()}`);

  return lines.filter((l) => l !== "").join("\n");
}
