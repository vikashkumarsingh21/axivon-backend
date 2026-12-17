import { CONTACT_CONFIG } from "../../../config/contact";
import {
  renderEmailHtml,
  renderEmailPlainText,
  formatKolkataDateTime,
  escapeHtml,
} from "./base-layout";

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export type EmailTemplateKey =
  | "CONTACT_ENQUIRY_RECEIVED"
  | "CONTACT_ENQUIRY_ACK"
  | "CAREER_APPLICATION_RECEIVED"
  | "CAREER_APPLICATION_ACK"
  | "CAREER_APPLICATION_STATUS_UPDATED"
  | "PARTNER_APPLICATION_RECEIVED"
  | "PARTNER_APPLICATION_ACK"
  | "PARTNER_MEETING_SCHEDULED"
  | "PARTNER_APPLICATION_APPROVED"
  | "PARTNER_APPLICATION_REJECTED"
  | "PARTNER_ACCOUNT_ACTIVATION"
  | "PARTNER_ONBOARDING_REMINDER"
  | "BROKER_KYC_STATUS"
  | "BROKER_WITHDRAWAL_STATUS"
  | "COMMISSION_PAYOUT_STATUS"
  | "PARTNER_CONTRACT_UPDATE"
  | "NEW_LEAD_REGISTERED"
  | "LEAD_ACKNOWLEDGEMENT"
  | "LEAD_ASSIGNED"
  | "LEAD_STATUS_UPDATED"
  | "CLIENT_WELCOME"
  | "CLIENT_ACCOUNT_ACTIVATION"
  | "PROPOSAL_SENT"
  | "CONTRACT_SENT"
  | "CONTRACT_BROKER_COPY"
  | "CONTRACT_SIGNED"
  | "PAYMENT_REQUEST"
  | "PAYMENT_REMINDER"
  | "PAYMENT_RECEIVED"
  | "TASK_ASSIGNED"
  | "LEAVE_REQUEST_SUBMITTED"
  | "LEAVE_APPROVED"
  | "LEAVE_REJECTED"
  | "DEPARTMENT_MANAGER_INVITATION"
  | "PASSWORD_RESET"
  | "PASSWORD_CHANGED"
  | "WELCOME_EMAIL"
  | "EMAIL_CHANGE_VERIFICATION"
  | "EMAIL_CHANGE_SECURITY_ALERT"
  | "EMAIL_CHANGE_CONFIRMED"
  | "CERTIFICATE_ISSUED"
  | "INTERNSHIP_OFFER_LETTER"
  | "GENERAL_NOTIFICATION"
  | "GENERIC_NOTIFICATION";

export function renderEmailTemplate(
  key: string,
  variables: Record<string, any> = {}
): RenderedEmail {
  const appUrl = (process.env.FRONTEND_URL || process.env.NEXT_PUBLIC_APP_URL || "https://axivontech.in").replace(/\/+$/, "");
  const nowStr = formatKolkataDateTime();

  switch (key) {
    // ── 1. Contact Form Templates ───────────────────────────────────────────
    case "CONTACT_ENQUIRY_RECEIVED": {
      const clientName = variables.name || variables.clientName || variables.fullName || "Client";
      const subject = `[AxivonTech] New Contact Enquiry Received — ${clientName} [${variables.leadCode || "Inbound"}]`;
      const html = renderEmailHtml({
        title: "New Website Contact Enquiry",
        previewText: `New enquiry received from ${clientName} (${variables.service || "General"}).`,
        badge: { text: "New Enquiry", variant: "blue" },
        referenceId: variables.leadCode,
        paragraphs: [
          `A new contact enquiry has been submitted through the public website contact form on ${nowStr}.`,
        ],
        detailsTable: [
          { label: "Applicant Name", value: escapeHtml(clientName) },
          { label: "Email Address", value: `<a href="mailto:${variables.email}">${escapeHtml(variables.email)}</a>` },
          { label: "Phone Number", value: escapeHtml(variables.phone || "Not provided") },
          { label: "Company / Brand", value: escapeHtml(variables.company || "Independent") },
          { label: "Subject / Service", value: escapeHtml(variables.service || "General Inquiry") },
          { label: "Submission Time", value: nowStr },
        ],
        highlightBox: {
          title: "Message / Project Brief",
          content: escapeHtml(variables.message || "No message provided."),
          variant: "info",
        },
        ctaButton: variables.link
          ? { text: "Open Enquiry in Admin CRM", url: variables.link }
          : undefined,
      });

      const text = renderEmailPlainText({
        title: "New Website Contact Enquiry",
        referenceId: variables.leadCode,
        badge: { text: "New Enquiry" },
        paragraphs: [`A new contact enquiry was submitted on ${nowStr}.`],
        detailsTable: [
          { label: "Name", value: variables.name || "N/A" },
          { label: "Email", value: variables.email || "N/A" },
          { label: "Phone", value: variables.phone || "Not provided" },
          { label: "Company", value: variables.company || "Independent" },
          { label: "Subject", value: variables.service || "General Inquiry" },
          { label: "Submission Time", value: nowStr },
        ],
        highlightBox: {
          title: "Message",
          content: variables.message || "No message provided.",
        },
        ctaButton: variables.link
          ? { text: "Open CRM", url: variables.link }
          : undefined,
      });

      return { subject, html, text };
    }



    case "CONTACT_ENQUIRY_ACK": {
      const clientName = variables.name || variables.clientName || variables.fullName || "Valued Client";
      const subject = `Thank You for Contacting Axivon Technologies [${variables.leadCode || "Ref"}]`;
      const html = renderEmailHtml({
        title: "Thank You for Contacting Axivon Technologies",
        previewText: "We have received your enquiry and our team will review it shortly.",
        badge: { text: "Received", variant: "emerald" },
        referenceId: variables.leadCode,
        greeting: clientName,
        paragraphs: [
          `Thank you for reaching out to Axivon Technologies regarding <strong>${escapeHtml(variables.service || "our services")}</strong>.`,
          "We have successfully received your message. Our solutions architecture team is reviewing your requirements and will reach out with next steps.",
        ],
        detailsTable: [
          { label: "Enquiry Reference", value: escapeHtml(variables.leadCode || "N/A") },
          { label: "Service / Topic", value: escapeHtml(variables.service || "General Consultation") },
          { label: "Recorded At", value: nowStr },
        ],
        highlightBox: {
          title: "Direct Assistance & Escalation",
          content: `If you have immediate technical or proposal requirements, you may reach our direct line at <strong>+91 91572 26367</strong> or write to <strong>${CONTACT_CONFIG.email}</strong> quoting reference <code>${escapeHtml(variables.leadCode || "")}</code>.`,
          variant: "info",
        },
      });

      const text = renderEmailPlainText({
        title: "Thank You for Contacting Axivon Technologies",
        referenceId: variables.leadCode,
        greeting: variables.name || "Valued Client",
        paragraphs: [
          `Thank you for reaching out regarding ${variables.service || "our services"}.`,
          "We have received your message. Our solutions architecture team will review your requirements and follow up.",
        ],
        detailsTable: [
          { label: "Reference", value: variables.leadCode || "N/A" },
          { label: "Topic", value: variables.service || "General Consultation" },
          { label: "Recorded", value: nowStr },
        ],
      });

      return { subject, html, text };
    }



    // ── 2. Career & Internship Applications ──────────────────────────────────
    case "CAREER_APPLICATION_RECEIVED": {
      const subject = `[AxivonTech] New Career Application Received — ${variables.position || "Candidate"}`;
      const html = renderEmailHtml({
        title: "New Career / Internship Application",
        previewText: `Application submitted by ${variables.fullName || "Candidate"} for ${variables.position || "Open Role"}.`,
        badge: { text: "Job Application", variant: "blue" },
        referenceId: variables.applicationId,
        paragraphs: [
          `A new candidate application has been submitted via the careers portal on ${nowStr}.`,
        ],
        detailsTable: [
          { label: "Candidate Name", value: escapeHtml(variables.fullName || "N/A") },
          { label: "Email Address", value: `<a href="mailto:${variables.email}">${escapeHtml(variables.email)}</a>` },
          { label: "Phone Number", value: escapeHtml(variables.phone || "Not provided") },
          { label: "Applied Position", value: `<strong>${escapeHtml(variables.position || "General")}</strong>` },
          { label: "Current Location", value: escapeHtml(variables.location || "N/A") },
          { label: "Experience Level", value: escapeHtml(variables.experience || "Not specified") },
          { label: "Resume Reference", value: `<a href="${variables.resumeUrl}" target="_blank">View Resume Document</a>` },
          { label: "Portfolio / LinkedIn", value: escapeHtml(variables.portfolio || variables.linkedin || "N/A") },
        ],
        ctaButton: variables.resumeUrl
          ? { text: "Review Candidate Resume", url: variables.resumeUrl }
          : undefined,
      });

      const text = renderEmailPlainText({
        title: "New Career Application",
        referenceId: variables.applicationId,
        paragraphs: [`Application received for ${variables.position || "role"} on ${nowStr}.`],
        detailsTable: [
          { label: "Candidate", value: variables.fullName || "N/A" },
          { label: "Email", value: variables.email || "N/A" },
          { label: "Position", value: variables.position || "General" },
          { label: "Resume", value: variables.resumeUrl || "N/A" },
        ],
      });

      return { subject, html, text };
    }



    case "CAREER_APPLICATION_ACK": {
      const subject = "Your Application Has Been Received — Axivon Technologies";
      const html = renderEmailHtml({
        title: "Application Received Successfully",
        previewText: `Thank you for applying for ${variables.position || "a role"} at Axivon Technologies.`,
        badge: { text: "Application Logged", variant: "emerald" },
        referenceId: variables.applicationId,
        greeting: variables.fullName || "Applicant",
        paragraphs: [
          `Thank you for your interest in joining Axivon Technologies. We have received your application for the position of <strong>${escapeHtml(variables.position || "the role")}</strong>.`,
          "Our engineering leadership and talent acquisition team are currently reviewing your profile and credentials. If your qualifications match our current requirements, we will reach out to schedule an introductory conversation.",
        ],
        detailsTable: [
          { label: "Position Applied", value: escapeHtml(variables.position || "Open Position") },
          { label: "Application ID", value: escapeHtml(variables.applicationId || "Logged") },
          { label: "Submission Date", value: nowStr },
        ],
        highlightBox: {
          title: "Hiring Process Information",
          content: "Our typical review process takes between 3 to 7 business days. You do not need to resubmit your application during this period.",
          variant: "info",
        },
      });

      const text = renderEmailPlainText({
        title: "Application Received",
        referenceId: variables.applicationId,
        greeting: variables.fullName || "Applicant",
        paragraphs: [
          `Thank you for applying for ${variables.position || "the role"} at Axivon Technologies.`,
          "Our team is reviewing your profile and will contact you if your skills match our requirements.",
        ],
      });

      return { subject, html, text };
    }



    // ── 3. Partner / Broker Application System ──────────────────────────────
    case "PARTNER_APPLICATION_RECEIVED": {
      const subject = `[AxivonTech] New Business Partner Application — ${variables.applicationId || "BPA"}`;
      const html = renderEmailHtml({
        title: "New Business Partner Application",
        previewText: `New partner application from ${variables.name || "Applicant"} (${variables.applicationId}).`,
        badge: { text: "Partner Application", variant: "amber" },
        referenceId: variables.applicationId,
        paragraphs: [
          `A new Business Partner / Broker application has been submitted on ${nowStr}.`,
        ],
        detailsTable: [
          { label: "Applicant Name", value: escapeHtml(variables.name || "N/A") },
          { label: "Application ID", value: escapeHtml(variables.applicationId || "N/A") },
          { label: "Partner Role", value: escapeHtml(variables.occupation || "Broker Partner") },
          { label: "Submission Date", value: nowStr },
        ],
        ctaButton: {
          text: "Review Partner Application in Admin Portal",
          url: `${appUrl}/admin/business-partners/applications`,
        },
      });

      const text = renderEmailPlainText({
        title: "New Partner Application",
        referenceId: variables.applicationId,
        paragraphs: [`New partner application submitted by ${variables.name || "Applicant"}.`],
        ctaButton: {
          text: "Review in Admin Portal",
          url: `${appUrl}/admin/business-partners/applications`,
        },
      });

      return { subject, html, text };
    }



    case "PARTNER_APPLICATION_ACK": {
      const subject = "We Have Received Your Business Partner Application — Axivon Technologies";
      const html = renderEmailHtml({
        title: "Business Partner Application Received",
        previewText: `Your partner application ${variables.applicationId} is in review.`,
        badge: { text: "In Review", variant: "blue" },
        referenceId: variables.applicationId,
        ctaButton: variables.verificationLink
          ? { text: "Verify your email", url: variables.verificationLink } : undefined,
        greeting: variables.name || "Partner Applicant",
        paragraphs: [
          `Thank you for applying to join the <strong>Axivon Technologies Business Partner &amp; Broker Network</strong>.`,
          "We have successfully received your credentials and background information. Our partner development team is evaluating your application.",
        ],
        detailsTable: [
          { label: "Application ID", value: `<strong style="font-family: monospace;">${escapeHtml(variables.applicationId || "N/A")}</strong>` },
          { label: "Status", value: "Submitted / Under Initial Review" },
          { label: "Date Submitted", value: nowStr },
        ],
        highlightBox: {
          title: "Next Steps in Partner Onboarding",
          content: "1. Our team verifies partner eligibility and regional coverage.<br />2. If shortlisted, you will receive an invitation to schedule an onboarding consultation.<br />3. Upon approval, your dedicated Broker Portal login and referral credentials will be provisioned.",
          variant: "info",
        },
      });

      const text = renderEmailPlainText({
        title: "Partner Application Received",
        referenceId: variables.applicationId,
        ctaButton: variables.verificationLink
          ? { text: "Verify your email", url: variables.verificationLink } : undefined,
        greeting: variables.name || "Partner Applicant",
        paragraphs: [
          "Thank you for applying to join the Axivon Technologies Business Partner Network.",
          "Our partner development team is evaluating your application.",
        ],
      });

      return { subject, html, text };
    }



    case "PARTNER_MEETING_SCHEDULED": {
      const subject = "Your AxivonTech Partner Meeting Has Been Scheduled";
      const html = renderEmailHtml({
        title: "Partner Consultation Scheduled",
        previewText: `Your partner meeting is scheduled for ${variables.meetingDate || "upcoming"}.`,
        badge: { text: "Meeting Scheduled", variant: "emerald" },
        referenceId: variables.applicationId,
        greeting: variables.name || "Partner",
        paragraphs: [
          "We are pleased to invite you to an onboarding and alignment consultation for the Axivon Business Partner Network.",
          "Please review the scheduled date, time, and session details below:",
        ],
        detailsTable: [
          { label: "Meeting Date & Time", value: `<strong>${escapeHtml(variables.meetingDate || "To Be Announced")}</strong>` },
          { label: "Meeting Format", value: escapeHtml(variables.meetingType || "ONLINE") },
          { label: "Access Link / Venue", value: `<a href="${variables.locationOrLink}" target="_blank">${escapeHtml(variables.locationOrLink || "Link to be provided prior to call")}</a>` },
          { label: "Application ID", value: escapeHtml(variables.applicationId || "N/A") },
        ],
        highlightBox: {
          title: "Meeting Preparation",
          content: escapeHtml(variables.instructions || "Please have your business background, regional enterprise contacts, and preferred domain focus areas ready for discussion."),
          variant: "info",
        },
        ctaButton: variables.locationOrLink && variables.locationOrLink.startsWith("http")
          ? { text: "Join Meeting Room", url: variables.locationOrLink }
          : undefined,
      });

      const text = renderEmailPlainText({
        title: "Partner Consultation Scheduled",
        referenceId: variables.applicationId,
        greeting: variables.name || "Partner",
        paragraphs: [
          "Your onboarding consultation for the Axivon Partner Network has been scheduled.",
          `Date & Time: ${variables.meetingDate || "TBA"}`,
          `Format: ${variables.meetingType || "ONLINE"}`,
          `Link/Venue: ${variables.locationOrLink || "TBA"}`,
        ],
      });

      return { subject, html, text };
    }



    case "PARTNER_APPLICATION_APPROVED": {
      const partnerName = variables.name || variables.partnerName || variables.fullName || "Partner";
      const subject = "Congratulations! Your AxivonTech Partner Application Is Approved";
      const html = renderEmailHtml({
        title: "Partner Application Approved",
        previewText: "Your application to join the Axivon Business Partner Network has been officially approved.",
        badge: { text: "Approved", variant: "emerald" },
        referenceId: variables.applicationId,
        greeting: partnerName,
        paragraphs: [
          `We are pleased to inform you that your application (<strong>${escapeHtml(variables.applicationId || "")}</strong>) has been <strong>officially approved</strong>.`,
          "You are now authorized to register leads, introduce enterprise projects, and earn verified broker commissions across our service portfolio.",
          "Your dedicated Broker Portal login account and secure password setup link are being generated.",
        ],
        detailsTable: [
          { label: "Partner Name", value: escapeHtml(partnerName) },
          { label: "Application ID", value: escapeHtml(variables.applicationId || "N/A") },
          { label: "Approval Date", value: nowStr },
        ],
        highlightBox: {
          title: "Account Activation Notice",
          content: "You will receive a separate secure password setup invitation. Please complete your password setup upon receipt to access your real-time commission dashboard.",
          variant: "success",
        },
      });

      const text = renderEmailPlainText({
        title: "Partner Application Approved",
        referenceId: variables.applicationId,
        greeting: variables.name || "Partner",
        paragraphs: [
          "Your application has been officially approved.",
          "You are now authorized to introduce enterprise projects and earn verified commissions.",
        ],
      });

      return { subject, html, text };
    }



    case "PARTNER_APPLICATION_REJECTED": {
      const subject = "Update Regarding Your AxivonTech Partner Application";
      const html = renderEmailHtml({
        title: "Partner Application Status Update",
        previewText: "Important update regarding your Axivon Business Partner application.",
        badge: { text: "Decision Recorded", variant: "gray" },
        referenceId: variables.applicationId,
        greeting: variables.name || "Applicant",
        paragraphs: [
          `Thank you for taking the time to apply to the Axivon Technologies Business Partner Network and for sharing your background with us.`,
          "After careful consideration of our current regional quotas and strategic coverage requirements, we are unable to advance your partner application at this time.",
          "We sincerely appreciate your interest in Axivon Technologies and wish you the very best in your business endeavors.",
        ],
        detailsTable: [
          { label: "Application ID", value: escapeHtml(variables.applicationId || "N/A") },
          { label: "Review Date", value: nowStr },
        ],
      });

      const text = renderEmailPlainText({
        title: "Partner Application Status Update",
        referenceId: variables.applicationId,
        greeting: variables.name || "Applicant",
        paragraphs: [
          "Thank you for applying to the Axivon Business Partner Network.",
          "Due to current regional capacity, we are unable to approve your application at this time.",
        ],
      });

      return { subject, html, text };
    }



    case "PARTNER_ACCOUNT_ACTIVATION":
    case "PARTNER_ONBOARDING_REMINDER": {
      const isReminder = key === "PARTNER_ONBOARDING_REMINDER";
      const loginUrl = variables.loginUrl || `${appUrl}/login`;
      const activationUrl = variables.activationLink || variables.activationUrl || "";
      const hasActivationLink = Boolean(activationUrl);
      const designation = variables.designation || variables.partnerType || "Business Partner";
      const targetEmail = variables.email || variables.to || variables.loginId || "";
      const modeLabel = hasActivationLink
        ? "Activation Link"
        : variables.onboardingMethod === "MANUAL_PASSWORD"
          ? "Manual Password"
          : "Generated Password";

      const subject = isReminder
        ? hasActivationLink
          ? "Reminder: Activate Your AxivonTech Business Partner Account"
          : "Reminder: Complete Your AxivonTech Broker Portal Setup"
        : hasActivationLink
          ? "Activate Your AxivonTech Business Partner Account"
          : "Your AxivonTech Business Partner Portal Credentials";

      const introParagraphs = isReminder
        ? hasActivationLink
          ? [
              "You haven't completed your login and account setup yet — please complete your onboarding using the fresh single-use activation link below.",
              "For your security, issuing this reminder supersedes any earlier activation link and grants a fresh 48-hour window to choose your password.",
            ]
          : [
              "You haven't completed your login and onboarding setup yet — please sign in to the Broker Portal using the updated temporary credentials below to complete your onboarding.",
              "Sign in with your registered email address and set a private permanent password immediately after signing in.",
            ]
        : hasActivationLink
          ? [
              "Your official Axivon Technologies Business Partner account has been approved and provisioned.",
              "Use the button below to choose your confidential password and activate your Broker Portal access. This single-use activation link remains valid for 48 hours.",
            ]
          : [
              "Your official Axivon Technologies Business Partner account is active and ready for sign-in.",
              "Sign in at the Broker Portal using your registered email address and the temporary password below. You will be asked to set a private permanent password upon your first login.",
            ];

      const ctaLabel = isReminder
        ? hasActivationLink
          ? "Activate Account"
          : "Open Broker Portal"
        : hasActivationLink
          ? "Activate Account & Set Password"
          : "Open Broker Portal";

      const html = renderEmailHtml({
        title: isReminder
          ? hasActivationLink
            ? "Reminder: Activate Your Partner Account"
            : "Reminder: Complete Broker Portal Setup"
          : hasActivationLink
            ? "Activate Your Partner Account"
            : "Welcome to the Axivon Partner Network",
        previewText: isReminder
          ? "You haven't completed your onboarding setup yet. Complete your Business Partner setup today."
          : hasActivationLink
            ? "Your Business Partner account is ready. Use your single-use 48-hour link to set your password."
            : "Your Business Partner portal login credentials are ready.",
        badge: isReminder
          ? { text: "Onboarding Reminder", variant: "amber" }
          : hasActivationLink
            ? { text: "48h Activation Link", variant: "amber" }
            : { text: "Account Active", variant: "emerald" },
        referenceId: variables.partnerId,
        greeting: variables.name || "Partner",
        paragraphs: introParagraphs,
        detailsTable: [
          { label: "Login ID (Registered Email)", value: `<strong style="font-family: monospace;">${escapeHtml(targetEmail)}</strong>` },
          { label: "Assigned Role / Designation", value: escapeHtml(designation) },
          { label: "Partner ID", value: `<span style="font-family: monospace;">${escapeHtml(variables.partnerId || "AXP-NEW")}</span>` },
          { label: "Referral Code", value: `<strong style="color: #856d47; font-family: monospace;">${escapeHtml(variables.referralCode || "PENDING")}</strong>` },
          ...(isReminder ? [{ label: "Onboarding Method", value: escapeHtml(modeLabel) }] : []),
          { label: "Broker Portal URL", value: `<a href="${escapeHtml(loginUrl)}" style="color: #176144; text-decoration: underline;">${escapeHtml(loginUrl)}</a>` },
          ...(hasActivationLink
            ? [{ label: "Activation Validity", value: isReminder ? "Fresh single-use link (expires in 48 hours)" : "Single-use link (expires in 48 hours)" }]
            : []),
        ],
        highlightBox: variables.temporaryPassword
          ? {
              title: isReminder ? "Fresh Temporary Login Password" : "Temporary Login Password",
              content: `Temporary Password: <strong style="font-family: monospace; font-size: 15px; background: #e7e5e4; color: #1c1917; padding: 3px 8px; border-radius: 4px;">${escapeHtml(variables.temporaryPassword)}</strong><br /><span style="font-size: 12px; color: #57534e; display: inline-block; margin-top: 6px;">${
                isReminder
                  ? "This temporary password replaces any earlier unredeemed temporary password. Please change it immediately after your first sign-in."
                  : "Please change this password immediately after your first sign-in."
              }</span>`,
              variant: "warning",
            }
          : {
              title: isReminder ? "Next Step: Complete Activation & Onboarding" : "Next Step: Set Your Password",
              content: isReminder
                ? "Click the button below to activate your account, set your confidential password, and finish your partner onboarding steps."
                : "Click the activation button below to set your password and unlock lead registration, project tracking, and partner payouts.",
              variant: "info",
            },
        ctaButton: {
          text: ctaLabel,
          url: hasActivationLink ? activationUrl : loginUrl,
        },
        securityNote: hasActivationLink
          ? "For your security, this single-use activation link expires in 48 hours and can only be used once. Axivon staff will never ask for your password."
          : "Never share your temporary password. Replace it with a strong permanent password on first login.",
      });

      const text = renderEmailPlainText({
        title: isReminder
          ? "Reminder: Complete Your AxivonTech Partner Onboarding"
          : hasActivationLink
            ? "Activate Your AxivonTech Partner Account"
            : "Your AxivonTech Partner Portal Credentials",
        referenceId: variables.partnerId,
        greeting: variables.name || "Partner",
        paragraphs: [
          ...introParagraphs,
          `Login ID (Registered Email): ${targetEmail || "N/A"}`,
          `Assigned Role / Designation: ${designation}`,
          `Partner ID: ${variables.partnerId || "AXP-NEW"}`,
          `Referral Code: ${variables.referralCode || "N/A"}`,
          `Broker Portal URL: ${loginUrl}`,
          variables.temporaryPassword
            ? `Temporary Password: ${variables.temporaryPassword} (change after first login)`
            : "",
        ].filter(Boolean),
        ctaButton: {
          text: ctaLabel,
          url: hasActivationLink ? activationUrl : loginUrl,
        },
        securityNote: hasActivationLink
          ? "Single-use activation link expires in 48 hours."
          : "Change your temporary password immediately after your first login.",
      });

      return { subject, html, text };
    }



    // ── 4. CRM & Sales Workflows ─────────────────────────────────────────────
    case "NEW_WEBSITE_LEAD":
    case "NEW_LEAD_REGISTERED": {
      const leadName = variables.name || variables.clientName || variables.fullName || "";
      const subject = `[AxivonTech CRM] New Lead Registered — ${leadName ? `${leadName} [${variables.leadCode || "Lead"}]` : (variables.leadCode || "Lead")}`;
      const html = renderEmailHtml({
        title: "New Lead Registered in CRM",
        previewText: `New lead registered: ${variables.name || "Client"} (${variables.leadCode}).`,
        badge: { text: "CRM Lead", variant: "emerald" },
        referenceId: variables.leadCode,
        paragraphs: [
          `A new enterprise lead has been registered in the CRM on ${nowStr}.`,
        ],
        detailsTable: [
          { label: "Client Name", value: escapeHtml(variables.name || "N/A") },
          { label: "Email Address", value: escapeHtml(variables.email || "N/A") },
          { label: "Phone Number", value: escapeHtml(variables.phone || "N/A") },
          { label: "Company / Brand", value: escapeHtml(variables.company || "Independent") },
          { label: "Required Service", value: `<strong>${escapeHtml(variables.service || "Software Development")}</strong>` },
          { label: "Estimated Budget", value: escapeHtml(variables.budget || "Flexible") },
          { label: "Assigned Broker", value: escapeHtml(variables.brokerName || "Direct Website / Internal") },
        ],
        highlightBox: {
          title: "Project Brief",
          content: escapeHtml(variables.message || "No brief specified."),
          variant: "info",
        },
        ctaButton: variables.link
          ? { text: "View Lead in AXIVON ONE CRM", url: variables.link }
          : undefined,
      });

      const text = renderEmailPlainText({
        title: "New Lead Registered",
        referenceId: variables.leadCode,
        paragraphs: [`New lead registered: ${variables.name || "Client"} on ${nowStr}.`],
        detailsTable: [
          { label: "Name", value: variables.name || "N/A" },
          { label: "Company", value: variables.company || "Independent" },
          { label: "Service", value: variables.service || "N/A" },
        ],
      });

      return { subject, html, text };
    }



    case "CLIENT_WELCOME": {
      const clientName = variables.clientName || variables.name || variables.fullName || "Valued Client";
      const subject = `Welcome to Axivon Technologies — Official Onboarding & Project Overview`;
      const html = renderEmailHtml({
        title: "Welcome to Axivon Technologies",
        previewText: `Welcome ${clientName}! We are pleased to initiate collaboration on your project deliverables.`,
        badge: { text: "Client Onboarding", variant: "emerald" },
        greeting: clientName,
        paragraphs: [
          `Welcome to <strong>Axivon Technologies</strong>. We are delighted to partner with you and officially commence onboarding for your technical solutions and digital deliverables.`,
          `Our dedicated solutions architecture and delivery teams have registered your client profile and initiated project scoping to ensure a seamless execution lifecycle.`,
        ],
        detailsTable: [
          { label: "Client Name", value: escapeHtml(clientName) },
          { label: "Company / Organization", value: escapeHtml(variables.company || "Independent") },
          { label: "Project Title", value: `<strong>${escapeHtml(variables.projectName || variables.projectTitle || "Enterprise Deliverables")}</strong>` },
          { label: "Service Domain", value: escapeHtml(variables.service || "Custom Software & Technology Solutions") },
          { label: "Official Support Inquiries", value: `<a href="mailto:${variables.contactEmail || "info@axivontech.in"}">${escapeHtml(variables.contactEmail || "info@axivontech.in")}</a>` },
          { label: "Direct Telephone Line", value: escapeHtml(variables.contactPhone || "+91 91572 26367") },
        ],
        highlightBox: {
          title: "Dedicated Executive Governance",
          content: "Every Axivon enterprise engagement is backed by direct milestone governance, contractual service level agreements, and responsive account management. Our team will coordinate your kickoff consultation shortly.",
          variant: "info",
        },
        ctaButton: {
          text: "Access Axivon Client Portal",
          url: variables.portalUrl || `${appUrl}/login`,
        },
      });

      const text = renderEmailPlainText({
        title: "Welcome to Axivon Technologies",
        greeting: clientName,
        paragraphs: [
          `Welcome to Axivon Technologies. We are pleased to initiate collaboration on your technical deliverables.`,
          `Our team has registered your client profile and commenced project scoping.`,
        ],
        detailsTable: [
          { label: "Client Name", value: clientName },
          { label: "Company", value: variables.company || "Independent" },
          { label: "Project", value: variables.projectName || variables.projectTitle || "Enterprise Deliverables" },
          { label: "Support", value: variables.contactEmail || "info@axivontech.in" },
          { label: "Phone", value: variables.contactPhone || "+91 91572 26367" },
        ],
        ctaButton: {
          text: "Client Portal",
          url: variables.portalUrl || `${appUrl}/login`,
        },
      });

      return { subject, html, text };
    }

    case "LEAD_ASSIGNED": {
      const subject = `New Lead Assigned to You — ${variables.leadCode || "Axivon CRM"}`;
      const html = renderEmailHtml({
        title: "Lead Assignment Notification",
        previewText: `You have been assigned to handle lead ${variables.leadCode || ""}.`,
        badge: { text: "Assigned to You", variant: "blue" },
        referenceId: variables.leadCode,
        greeting: variables.assigneeName || "Team Member",
        paragraphs: [
          `You have been assigned as the primary representative for prospective client <strong>${escapeHtml(variables.clientName || "Client")}</strong>.`,
          "Please review the client brief and initiate the initial technical qualification call within the designated response window.",
        ],
        detailsTable: [
          { label: "Client Name", value: escapeHtml(variables.clientName || "N/A") },
          { label: "Lead Code", value: escapeHtml(variables.leadCode || "N/A") },
          { label: "Service Focus", value: escapeHtml(variables.service || "Custom Software") },
          { label: "Assigned By", value: escapeHtml(variables.assignedBy || "Administrator") },
        ],
        ctaButton: variables.link
          ? { text: "Open Lead Details", url: variables.link }
          : undefined,
      });

      const text = renderEmailPlainText({
        title: "Lead Assigned",
        referenceId: variables.leadCode,
        greeting: variables.assigneeName || "Team Member",
        paragraphs: [`Lead ${variables.leadCode} has been assigned to you.`],
      });

      return { subject, html, text };
    }

    case "LEAD_STATUS_UPDATED": {
      const recipientName = variables.name || variables.clientName || variables.assigneeName || "Team Member";
      const statusLabel = variables.statusLabel || variables.status || "Updated";
      const leadCode = variables.leadCode || "AXV-LEAD";
      const linkUrl = typeof variables.link === "string" && variables.link.startsWith("/")
        ? `${appUrl}${variables.link}`
        : variables.link;
      const subject = `CRM Lead Update [${leadCode}]: ${statusLabel} — Axivon Technologies`;
      const html = renderEmailHtml({
        title: "Lead Status Updated",
        previewText: `Lead ${leadCode} moved to ${statusLabel}.`,
        badge: { text: statusLabel, variant: "blue" },
        referenceId: leadCode,
        greeting: recipientName,
        paragraphs: [
          `The CRM status for lead <strong>${escapeHtml(variables.clientName || leadCode)}</strong> has been updated to <strong>${escapeHtml(statusLabel)}</strong>.`,
          ...(variables.notes ? [escapeHtml(variables.notes)] : []),
        ],
        detailsTable: [
          { label: "Lead Reference", value: `<strong style="font-family: monospace;">${escapeHtml(leadCode)}</strong>` },
          { label: "Client / Contact", value: escapeHtml(variables.clientName || "N/A") },
          { label: "Updated Status", value: `<strong style="color: #176144;">${escapeHtml(statusLabel)}</strong>` },
          { label: "Updated On", value: nowStr },
        ],
        ctaButton: linkUrl ? { text: "View Lead Record", url: linkUrl } : undefined,
      });

      const text = renderEmailPlainText({
        title: "Lead Status Updated",
        referenceId: leadCode,
        greeting: recipientName,
        paragraphs: [
          `Lead ${leadCode} status updated to ${statusLabel}.`,
          ...(variables.notes ? [String(variables.notes)] : []),
        ],
        ctaButton: linkUrl ? { text: "View Lead Record", url: linkUrl } : undefined,
      });

      return { subject, html, text };
    }

    case "PROPOSAL_SENT": {
      const clientName = variables.clientName || variables.name || "Valued Client";
      const proposalTitle = variables.title || variables.proposalTitle || "Commercial & Technical Proposal";
      const proposalNumber = variables.proposalNumber || variables.referenceId || "AXV-PROP";
      const amountDisplay = variables.amount ? `${variables.currency || "INR"} ${variables.amount}` : "Per Schedule";
      const validUntil = variables.validUntil || "Within 14 days";
      const actionUrl = variables.link || `${appUrl}/contact`;
      const subject = `Project Proposal: ${proposalTitle} [${proposalNumber}] — Axivon Technologies`;

      const html = renderEmailHtml({
        title: "Commercial & Technical Proposal",
        previewText: `Your proposal ${proposalNumber} (${proposalTitle}) from Axivon Technologies is ready for review.`,
        badge: { text: "Proposal Sent", variant: "emerald" },
        referenceId: proposalNumber,
        greeting: clientName,
        paragraphs: [
          `Thank you for exploring a technology engagement with <strong>Axivon Technologies</strong>. We have prepared your proposal for <strong>${escapeHtml(proposalTitle)}</strong>.`,
          "Please review the commercial summary below and reply to this email with any scope refinements or your confirmation to proceed with contract execution.",
        ],
        detailsTable: [
          { label: "Proposal Reference", value: `<strong style="font-family: monospace;">${escapeHtml(proposalNumber)}</strong>` },
          { label: "Proposal Title", value: escapeHtml(proposalTitle) },
          { label: "Proposed Fee", value: `<strong style="color: #176144; font-size: 14px;">${escapeHtml(amountDisplay)}</strong>` },
          { label: "Valid Until", value: escapeHtml(validUntil) },
          { label: "Issued On", value: nowStr },
        ],
        highlightBox: {
          title: "Next Steps",
          content: `Questions or revisions? Reply directly to <strong>${CONTACT_CONFIG.email}</strong> or call <strong>${CONTACT_CONFIG.phoneDisplay}</strong> quoting <code>${escapeHtml(proposalNumber)}</code>.`,
          variant: "info",
        },
        ctaButton: {
          text: "Discuss or Confirm Proposal",
          url: actionUrl,
        },
      });

      const text = renderEmailPlainText({
        title: "Commercial & Technical Proposal",
        referenceId: proposalNumber,
        greeting: clientName,
        paragraphs: [
          `Your proposal ${proposalNumber} for ${proposalTitle} is ready for review.`,
          `Proposed Fee: ${amountDisplay}`,
          `Valid Until: ${validUntil}`,
          `Reply to ${CONTACT_CONFIG.email} to confirm or request adjustments.`,
        ],
        ctaButton: {
          text: "Discuss or Confirm Proposal",
          url: actionUrl,
        },
      });

      return { subject, html, text };
    }



    // ── 5. Project, Contract & Financial Workflows ───────────────────────────
    case "CONTRACT_BROKER_COPY": {
      const project = variables.projectTitle || "Software Engineering Services";
      const contractRef = variables.contractNumber || variables.referenceId || "AXV-AGREEMENT";
      const subject = `Agreement Copy: ${project} | Axivon Technologies`;
      const common = {
        title: "Referral Agreement Copy",
        badge: { text: "Partner Copy", variant: "gray" as const },
        referenceId: contractRef,
        greeting: variables.name || "Partner",
      };
      const message = `The attached PDF is your reference copy of the Service Agreement for ${project}. The client has received a separate execution and payment invitation.`;
      return {
        subject,
        html: renderEmailHtml({
          ...common,
          paragraphs: [escapeHtml(message)],
          detailsTable: [
            { label: "Contract Reference", value: `<strong style="font-family: monospace;">${escapeHtml(contractRef)}</strong>` },
            { label: "Project Title", value: escapeHtml(project) },
            ...(variables.advanceAmount
              ? [{ label: "Advance / Due Now", value: `<strong>${escapeHtml(variables.advanceAmount)}</strong>` }]
              : []),
          ],
          paymentCallout: variables.paymentUrl
            ? {
                title: "Client Razorpay Payment Link",
                amount: variables.advanceAmount || undefined,
                reference: contractRef,
                description: "Share or track this official advance settlement link with the client if requested.",
                buttonText: "Open Payment Link",
                buttonUrl: variables.paymentUrl,
              }
            : undefined,
        }),
        text: renderEmailPlainText({
          ...common,
          paragraphs: [
            message,
            ...(variables.paymentUrl ? [`Official client payment link: ${variables.paymentUrl}`] : []),
          ],
        }),
      };
    }

    case "CONTRACT_SENT": {
      const clientName = variables.clientName || variables.name || "Client";
      const projectTitle = variables.projectTitle || "Software Engineering Services";
      const contractRef = variables.contractNumber || variables.referenceId || "AXV-AGREEMENT";
      const reviewUrl = variables.signUrl || variables.contractUrl || `${appUrl}/contracts/${variables.signToken || ""}`;
      const paymentUrl = variables.paymentUrl || "";
      const advanceAmount = variables.advanceAmount || "";
      const expectedCompletion = variables.expectedCompletionDate || variables.timeline || "";
      const subject = `Service Agreement & Advance Payment: ${projectTitle} — Axivon Technologies`;

      const html = renderEmailHtml({
        title: "Service Agreement & Project Kickoff",
        previewText: `Your Service Agreement for ${projectTitle} (${contractRef}) is ready for review, signature, and kickoff payment.`,
        badge: { text: "Action Required", variant: "amber" },
        referenceId: contractRef,
        greeting: clientName,
        paragraphs: [
          `We have prepared the Service Agreement and commercial schedule for <strong>${escapeHtml(projectTitle)}</strong>. A PDF copy is attached for your records.`,
          "Please complete the two kickoff steps below: <strong>review &amp; execute the agreement</strong> (digitally or by returning the signed PDF to <a href=\"mailto:info@axivontech.in\" style=\"color: #176144; text-decoration: underline;\">info@axivontech.in</a>) and <strong>settle the advance fee via Razorpay</strong>.",
        ],
        detailsTable: [
          { label: "Contract Reference", value: `<strong style="font-family: monospace;">${escapeHtml(contractRef)}</strong>` },
          { label: "Project Title", value: escapeHtml(projectTitle) },
          { label: "Service Domain", value: escapeHtml(variables.serviceType || "Custom Software Development") },
          { label: "Total Project Fee", value: `<strong style="color: #176144; font-size: 14px;">${escapeHtml(variables.currency || "INR")} ${escapeHtml(variables.amount || "0")}</strong>` },
          ...(advanceAmount ? [{ label: "Advance Due Now", value: `<strong style="color: #1c1917;">${escapeHtml(advanceAmount)}</strong>` }] : []),
          ...(expectedCompletion ? [{ label: "Timeline / Target", value: escapeHtml(expectedCompletion) }] : []),
          { label: "Issued On", value: nowStr },
        ],
        paymentCallout: paymentUrl
          ? {
              title: "Step 1 · Advance Kickoff Payment (Razorpay)",
              amount: advanceAmount || `${variables.currency || "INR"} ${variables.amount || "0"}`,
              reference: contractRef,
              description: "Settle your advance payment directly through Razorpay using the button below to initiate engineering kickoff and receive an instant tax invoice.",
              buttonText: "Pay Advance Now",
              buttonUrl: paymentUrl,
            }
          : undefined,
        highlightBox: {
          title: paymentUrl ? "Step 2 · Execute Agreement" : "Next Steps",
          content: paymentUrl
            ? "Review &amp; sign the agreement using the button below, or reply with a signed PDF to <strong>info@axivontech.in</strong>."
            : "Review &amp; sign the agreement using the button below, or reply with a signed PDF to <strong>info@axivontech.in</strong>.",
          variant: "info",
        },
        ctaButton: {
          text: "Review & Sign Agreement",
          url: reviewUrl,
          variant: paymentUrl ? "secondary" : "primary",
        },
        securityNote: `Agreement Review Portal: ${reviewUrl}`,
      });

      const text = renderEmailPlainText({
        title: "Service Agreement & Project Kickoff",
        referenceId: contractRef,
        greeting: clientName,
        paragraphs: [
          `Your software services agreement for ${projectTitle} is attached and ready for review.`,
          `Total Project Fee: ${variables.currency || "INR"} ${variables.amount || "0"}`,
          ...(advanceAmount ? [`Advance Due Now: ${advanceAmount}`] : []),
          "Return signed copy to info@axivontech.in or sign digitally at the review portal below.",
        ],
        paymentCallout: paymentUrl
          ? {
              title: "Advance Payment (Razorpay)",
              amount: advanceAmount || undefined,
              reference: contractRef,
              description: "Complete your advance remittance via Razorpay to activate kickoff.",
              buttonText: "Pay Advance Now",
              buttonUrl: paymentUrl,
            }
          : undefined,
        ctaButton: {
          text: "Review & Sign Agreement",
          url: reviewUrl,
        },
      });

      return { subject, html, text };
    }



    case "CONTRACT_SIGNED": {
      const clientName = variables.clientName || variables.name || "Valued Client";
      const projectTitle = variables.projectTitle || "Software Engineering Services";
      const contractRef = variables.contractNumber || variables.referenceId || "AXV-CONTRACT";
      const subject = `Contract Confirmed & Executed: ${projectTitle} — Axivon Technologies`;

      const html = renderEmailHtml({
        title: "Service Agreement Officially Executed",
        previewText: `The agreement for ${projectTitle} has been signed and confirmed.`,
        badge: { text: "Contract Executed", variant: "emerald" },
        referenceId: contractRef,
        greeting: clientName,
        paragraphs: [
          `Thank you for confirming your agreement for <strong>${escapeHtml(projectTitle)}</strong>. We are thrilled to partner with you and bring this solution to life.`,
          "The executed agreement has been recorded in the company registry. Our engineering lead will be in touch shortly to schedule the technical discovery kickoff.",
        ],
        detailsTable: [
          { label: "Contract Reference", value: `<strong style="font-family: monospace;">${escapeHtml(contractRef)}</strong>` },
          { label: "Project Title", value: escapeHtml(projectTitle) },
          { label: "Signatory", value: escapeHtml(variables.signerName || clientName) },
          { label: "Execution Timestamp", value: variables.signedAt || nowStr },
          { label: "Contract Status", value: `<span style="color: #176144; font-weight: bold;">SIGNED & ACTIVE</span>` },
        ],
        highlightBox: {
          title: "Next Steps: Technical Kickoff",
          content: "Our team is configuring your repository environment and architecture roadmap. Your primary account manager will connect within 24 business hours.",
          variant: "success",
        },
      });

      const text = renderEmailPlainText({
        title: "Agreement Executed",
        referenceId: contractRef,
        greeting: clientName,
        paragraphs: [
          `Your agreement for ${projectTitle} has been successfully executed.`,
          `Signatory: ${variables.signerName || clientName}`,
          `Execution Date: ${variables.signedAt || nowStr}`,
        ],
      });

      return { subject, html, text };
    }



    case "BROKER_KYC_STATUS": {
      const partnerName = variables.name || variables.partnerName || "Partner";
      const approved = String(variables.status || "").toUpperCase() === "VERIFIED";
      const subject = approved
        ? "Partner KYC Verified — Axivon Technologies"
        : "Action Required: Partner KYC Update Needed — Axivon Technologies";
      const portalUrl = `${appUrl}/broker/onboarding`;
      const html = renderEmailHtml({
        title: approved ? "Partner KYC Verified" : "Partner KYC Requires Attention",
        previewText: approved
          ? "Your identity and payout KYC verification is complete."
          : "Please review remarks and resubmit your KYC details.",
        badge: { text: approved ? "KYC Verified" : "Update Needed", variant: approved ? "emerald" : "amber" },
        referenceId: variables.partnerId,
        greeting: partnerName,
        paragraphs: [
          approved
            ? "Your Business Partner Aadhaar & payout KYC verification has been reviewed and approved."
            : "Your KYC verification requires an update before commission withdrawals can be processed.",
        ],
        detailsTable: [
          { label: "Partner ID", value: `<strong style="font-family: monospace;">${escapeHtml(variables.partnerId || "PARTNER")}</strong>` },
          { label: "KYC Status", value: `<strong style="color: ${approved ? "#176144" : "#b45309"};">${approved ? "VERIFIED" : "ACTION REQUIRED"}</strong>` },
          ...(variables.remarks ? [{ label: "Reviewer Remarks", value: escapeHtml(variables.remarks) }] : []),
        ],
        ctaButton: {
          text: approved ? "Open Broker Portal" : "Review & Resubmit KYC",
          url: portalUrl,
        },
      });
      const text = renderEmailPlainText({
        title: approved ? "Partner KYC Verified" : "Partner KYC Update Needed",
        referenceId: variables.partnerId,
        greeting: partnerName,
        paragraphs: [
          approved ? "Your KYC verification has been approved." : "Your KYC requires an update.",
          ...(variables.remarks ? [`Remarks: ${variables.remarks}`] : []),
        ],
        ctaButton: { text: "Open Broker Portal", url: portalUrl },
      });
      return { subject, html, text };
    }

    case "BROKER_WITHDRAWAL_STATUS": {
      const partnerName = variables.name || variables.partnerName || "Partner";
      const status = String(variables.status || "UPDATED").toUpperCase();
      const refCode = variables.referenceCode || "PAYOUT";
      const amount = variables.amount || "";
      const portalUrl = `${appUrl}/broker/commissions`;
      const isPaid = status === "COMPLETED";
      const isRejected = status === "REJECTED";
      const subject = `Payout ${isPaid ? "Settled" : status} [${refCode}] — Axivon Technologies`;
      const html = renderEmailHtml({
        title: isPaid ? "Partner Payout Settled" : isRejected ? "Partner Payout Request Rejected" : "Partner Payout Approved",
        previewText: `Withdrawal ${refCode}${amount ? ` (${amount})` : ""} is now ${status}.`,
        badge: { text: status, variant: isPaid ? "emerald" : isRejected ? "red" : "amber" },
        referenceId: refCode,
        greeting: partnerName,
        paragraphs: [
          isPaid
            ? `Your commission withdrawal request <strong>${escapeHtml(refCode)}</strong> has been settled.`
            : isRejected
              ? `Your withdrawal request <strong>${escapeHtml(refCode)}</strong> could not be processed.`
              : `Your withdrawal request <strong>${escapeHtml(refCode)}</strong> has been approved and queued for settlement.`,
        ],
        detailsTable: [
          { label: "Reference Code", value: `<strong style="font-family: monospace;">${escapeHtml(refCode)}</strong>` },
          ...(amount ? [{ label: "Payout Amount", value: `<strong>${escapeHtml(amount)}</strong>` }] : []),
          { label: "Status", value: escapeHtml(status) },
          ...(variables.transactionRef ? [{ label: "UTR / Transaction Ref", value: `<strong style="font-family: monospace;">${escapeHtml(variables.transactionRef)}</strong>` }] : []),
          ...(variables.reason ? [{ label: "Remarks", value: escapeHtml(variables.reason) }] : []),
        ],
        ctaButton: { text: "View Commission Ledger", url: portalUrl },
      });
      const text = renderEmailPlainText({
        title: `Payout ${status}`,
        referenceId: refCode,
        greeting: partnerName,
        paragraphs: [
          `Withdrawal ${refCode}${amount ? ` (${amount})` : ""} is now ${status}.`,
          ...(variables.transactionRef ? [`UTR: ${variables.transactionRef}`] : []),
          ...(variables.reason ? [`Reason: ${variables.reason}`] : []),
        ],
        ctaButton: { text: "View Commission Ledger", url: portalUrl },
      });
      return { subject, html, text };
    }

    case "COMMISSION_PAYOUT_STATUS": {
      const partnerName = variables.name || variables.partnerName || "Partner";
      const status = String(variables.status || "UPDATED").toUpperCase();
      const refCode = variables.payoutReference || variables.referenceCode || "COMMISSION";
      const portalUrl = `${appUrl}/broker/commissions`;
      const isPaid = status === "PAID";
      const isRejected = status === "REJECTED";
      const subject = `Commission ${isPaid ? "Paid & Settled" : status}${variables.payoutReference ? ` [${variables.payoutReference}]` : ""} — Axivon Technologies`;
      const html = renderEmailHtml({
        title: isPaid ? "Commission Payout Settled" : isRejected ? "Commission Payout Rejected" : "Commission Payout Processing",
        previewText: `Commission update (${status})${variables.amount ? ` for ${variables.amount}` : ""}.`,
        badge: { text: status, variant: isPaid ? "emerald" : isRejected ? "red" : "amber" },
        referenceId: refCode,
        greeting: partnerName,
        paragraphs: [
          isPaid
            ? "Your commission payout has been settled by Finance."
            : isRejected
              ? "Your commission payout request was returned by Finance. Please review the reason below."
              : "Your commission payout request has been approved and is currently being processed.",
        ],
        detailsTable: [
          ...(variables.amount ? [{ label: "Commission Amount", value: `<strong>${escapeHtml(variables.amount)}</strong>` }] : []),
          { label: "Status", value: escapeHtml(status) },
          ...(variables.payoutReference ? [{ label: "UTR / Settlement Ref", value: `<strong style="font-family: monospace;">${escapeHtml(variables.payoutReference)}</strong>` }] : []),
          ...(variables.reason ? [{ label: "Remarks", value: escapeHtml(variables.reason) }] : []),
        ],
        ctaButton: { text: "Open Commissions", url: portalUrl },
      });
      const text = renderEmailPlainText({
        title: `Commission ${status}`,
        referenceId: refCode,
        greeting: partnerName,
        paragraphs: [
          `Commission status: ${status}${variables.amount ? ` (${variables.amount})` : ""}.`,
          ...(variables.payoutReference ? [`UTR: ${variables.payoutReference}`] : []),
          ...(variables.reason ? [`Remarks: ${variables.reason}`] : []),
        ],
        ctaButton: { text: "Open Commissions", url: portalUrl },
      });
      return { subject, html, text };
    }

    case "PARTNER_CONTRACT_UPDATE": {
      const partnerName = variables.name || variables.partnerName || "Partner";
      const projectCode = variables.projectCode || "AXV-PRJ";
      const actionTitle = variables.title || "Partner Contract Update";
      const portalUrl = variables.link
        ? (String(variables.link).startsWith("/") ? `${appUrl}${variables.link}` : variables.link)
        : `${appUrl}/broker/projects`;
      const subject = `${actionTitle} [${projectCode}] — Axivon Technologies`;
      const html = renderEmailHtml({
        title: actionTitle,
        previewText: variables.message || `${actionTitle} for ${projectCode}.`,
        badge: { text: variables.badgeText || "Contract Update", variant: variables.variant || "amber" },
        referenceId: projectCode,
        greeting: partnerName,
        paragraphs: [escapeHtml(variables.message || `There is a contract update for project ${projectCode}.`)],
        detailsTable: [
          { label: "Project Code", value: `<strong style="font-family: monospace;">${escapeHtml(projectCode)}</strong>` },
          ...(variables.contractName ? [{ label: "Agreement", value: escapeHtml(variables.contractName) }] : []),
          ...(variables.reason ? [{ label: "Notes / Reason", value: escapeHtml(variables.reason) }] : []),
        ],
        ctaButton: { text: "Review in Broker Portal", url: portalUrl },
      });
      const text = renderEmailPlainText({
        title: actionTitle,
        referenceId: projectCode,
        greeting: partnerName,
        paragraphs: [String(variables.message || `Update for ${projectCode}`)],
        ctaButton: { text: "Review in Broker Portal", url: portalUrl },
      });
      return { subject, html, text };
    }



    case "ATTENDANCE_INCOMPLETE_ALERT": {
      const subject = `Attendance review for ${variables.date || "your shift"}`;
      const common = { title: subject, greeting: variables.employeeName || "Team member" };
      const paragraphs = [
        `Recorded time: ${variables.workedHours}. Required time: ${variables.requiredHours}.`,
        `Shortfall: ${variables.shortfallHours}. Please review your attendance record and report any missing entries.`,
      ];
      return { subject, html: renderEmailHtml({ ...common, paragraphs: paragraphs.map(escapeHtml) }),
        text: renderEmailPlainText({ ...common, paragraphs }) };
    }

    case "COMMISSION_UNLOCKED": {
      const subject = "Commission update for " + (variables.projectName || "your project");
      const amount = [variables.amount, variables.commissionRate].filter(Boolean).join(" · ");
      const common = {
        title: "Commission available",
        greeting: variables.partnerName || variables.name || "Partner",
        ctaButton: { text: "Review commission", url: appUrl + "/broker/commissions" },
      };
      const paragraph = `Your commission for ${variables.projectName || "the project"} is available. ${amount}`;
      return {
        subject,
        html: renderEmailHtml({ ...common, paragraphs: [escapeHtml(paragraph)] }),
        text: renderEmailPlainText({ ...common, paragraphs: [paragraph] }),
      };
    }

    case "PAYMENT_REQUEST": {
      const clientName = variables.clientName || variables.name || "Valued Client";
      const projectTitle = variables.projectTitle || "Software Engineering Services";
      const invoiceRef = variables.invoiceNumber || variables.referenceId || "INV-AXV";
      const amountDisplay = `${variables.currency || "INR"} ${variables.amount || "0"}`;
      const subject = `Payment Request: ${projectTitle} — Axivon Technologies [${invoiceRef}]`;

      const html = renderEmailHtml({
        title: "Payment Invoice & Disbursement Request",
        previewText: `Invoice ${invoiceRef} for ${projectTitle} is ready for payment.`,
        badge: { text: "Payment Due", variant: "amber" },
        referenceId: invoiceRef,
        greeting: clientName,
        paragraphs: [
          `An invoice has been issued for milestone deliverables on <strong>${escapeHtml(projectTitle)}</strong>.`,
          `Please complete settlement of <strong>${escapeHtml(amountDisplay)}</strong> using the secure payment block below.`,
        ],
        detailsTable: [
          { label: "Invoice Reference", value: `<strong style="font-family: monospace;">${escapeHtml(invoiceRef)}</strong>` },
          { label: "Project", value: escapeHtml(projectTitle) },
          { label: "Milestone Scope", value: escapeHtml(variables.milestoneName || "Advance / Sprint Milestone") },
          { label: "Amount Due", value: `<strong style="color: #176144; font-size: 14px;">${escapeHtml(amountDisplay)}</strong>` },
          { label: "Due Date", value: escapeHtml(variables.dueDate || "Within 7 business days") },
        ],
        paymentCallout: variables.paymentLink
          ? {
              title: "Secure Online Payment",
              amount: amountDisplay,
              reference: invoiceRef,
              description: "Click below to pay via UPI, cards, or net banking and receive an instant tax invoice.",
              buttonText: "Pay Advance Now",
              buttonUrl: variables.paymentLink,
            }
          : undefined,
      });

      const text = renderEmailPlainText({
        title: "Payment Request",
        referenceId: invoiceRef,
        greeting: clientName,
        paragraphs: [
          `Invoice ${invoiceRef} issued for ${projectTitle}.`,
          `Amount: ${amountDisplay}`,
          `Due Date: ${variables.dueDate || "Within 7 business days"}`,
        ],
        ...(variables.paymentLink
          ? {
              paymentCallout: {
                title: "Secure Online Payment",
                amount: amountDisplay,
                reference: invoiceRef,
                description: "Complete payment using the link below.",
                buttonText: "Pay Advance Now",
                buttonUrl: variables.paymentLink,
              },
            }
          : {}),
      });

      return { subject, html, text };
    }

    case "PAYMENT_REMINDER": {
      const clientName = variables.clientName || variables.name || "Valued Client";
      const projectTitle = variables.projectTitle || "Software Engineering Services";
      const invoiceRef = variables.invoiceNumber || variables.referenceId || "INV-AXV";
      const amountDisplay = `${variables.currency || "INR"} ${variables.amount || "0"}`;
      const subject = `Payment Reminder: Milestone Disbursement for ${projectTitle} [${invoiceRef}]`;

      const html = renderEmailHtml({
        title: "Milestone Payment Reminder",
        previewText: `Reminder: Pending payment for ${projectTitle} (${amountDisplay}).`,
        badge: { text: "Payment Reminder", variant: "amber" },
        referenceId: invoiceRef,
        greeting: clientName,
        paragraphs: [
          `This is a reminder that an advance or milestone payment request for <strong>${escapeHtml(projectTitle)}</strong> is awaiting settlement.`,
          "Settling this payment keeps project deliverables and milestone execution on schedule.",
        ],
        detailsTable: [
          { label: "Payment Label", value: escapeHtml(variables.label || "Milestone Disbursement") },
          { label: "Amount Due", value: `<strong style="color: #176144; font-size: 14px;">${escapeHtml(amountDisplay)}</strong>` },
          { label: "Due Date", value: escapeHtml(variables.dueDate || "Within 48 hours") },
          { label: "Project Title", value: escapeHtml(projectTitle) },
        ],
        paymentCallout: variables.paymentLink
          ? {
              title: "Complete Pending Razorpay Settlement",
              amount: amountDisplay,
              reference: invoiceRef,
              description: "Settle via UPI, NetBanking, or Credit/Debit card using the button below to receive an instant invoice.",
              buttonText: "Pay Now via Razorpay",
              buttonUrl: variables.paymentLink,
            }
          : undefined,
      });

      const text = renderEmailPlainText({
        title: "Milestone Payment Reminder",
        referenceId: invoiceRef,
        greeting: clientName,
        paragraphs: [
          `Reminder for pending milestone payment on ${projectTitle}.`,
          `Amount Due: ${amountDisplay}`,
        ],
        ...(variables.paymentLink
          ? {
              paymentCallout: {
                title: "Complete Pending Settlement",
                amount: amountDisplay,
                reference: invoiceRef,
                description: "Complete payment online using the link below.",
                buttonText: "Pay Now",
                buttonUrl: variables.paymentLink,
              },
            }
          : {}),
      });

      return { subject, html, text };
    }

    case "PROJECT_STATUS_UPDATE": {
      const clientName = variables.clientName || variables.name || "Valued Client";
      const projectTitle = variables.projectTitle || "Software Engineering Project";
      const statusLabel = variables.statusLabel || variables.status || "Updated";
      const linkUrl = variables.link
        ? (String(variables.link).startsWith("/") ? `${appUrl}${variables.link}` : variables.link)
        : undefined;
      const subject = `Project Status Update: ${projectTitle} is now ${statusLabel}`;

      const html = renderEmailHtml({
        title: "Project Milestone Status Update",
        previewText: `Status update for ${projectTitle}: ${statusLabel}`,
        badge: { text: statusLabel, variant: "blue" },
        greeting: clientName,
        paragraphs: [
          `We are pleased to inform you that your project <strong>${escapeHtml(projectTitle)}</strong> has progressed to <strong>${escapeHtml(statusLabel)}</strong>.`,
          escapeHtml(variables.statusNotes || "Engineering sprints and milestone verifications are proceeding as planned."),
        ],
        detailsTable: [
          { label: "Project", value: escapeHtml(projectTitle) },
          { label: "New Status", value: `<strong style="color: #176144;">${escapeHtml(statusLabel)}</strong>` },
          { label: "Updated On", value: nowStr },
        ],
        ctaButton: linkUrl ? { text: "Open Project Portal", url: linkUrl } : undefined,
      });

      const text = renderEmailPlainText({
        title: "Project Status Update",
        greeting: clientName,
        paragraphs: [
          `Project: ${projectTitle}`,
          `New Status: ${statusLabel}`,
          `Notes: ${variables.statusNotes || "Milestone updated."}`,
        ],
        ctaButton: linkUrl ? { text: "Open Project Portal", url: linkUrl } : undefined,
      });

      return { subject, html, text };
    }



    // ── 5. Financial Workflows ────────────────────────────────────────────────
    case "PAYMENT_RECEIVED": {
      const supportPhone = variables.supportPhone || "+91 9473263768";
      const supportWhatsapp = variables.supportWhatsapp || supportPhone;
      const invoiceUrl = variables.invoiceUrl || `${appUrl}/client/invoices`;
      const subject = `Congratulations & Payment Confirmed — Axivon Technologies [${variables.paymentCode || "Receipt"}]`;
      const html = renderEmailHtml({
        title: "Congratulations! Payment Confirmed",
        previewText: `Verified payment of ${variables.amount || ""} received for ${variables.projectName || "your project"}.`,
        badge: { text: "Payment Verified", variant: "emerald" },
        referenceId: variables.paymentCode,
        greeting: variables.clientName || "Valued Client",
        paragraphs: [
          `Congratulations and thank you! We have successfully received and verified your payment of <strong>${escapeHtml(variables.amount || "₹0")}</strong> for <strong>${escapeHtml(variables.projectName || "your project")}</strong>.`,
          "Your official Invoice PDF is ready, and our engineering team is actively progressing on your project deliverables.",
        ],
        detailsTable: [
          { label: "Receipt / Payment Ref", value: escapeHtml(variables.paymentCode || "N/A") },
          { label: "Invoice Number", value: escapeHtml(variables.invoiceNumber || "N/A") },
          { label: "Amount Paid Now", value: `<strong>${escapeHtml(variables.amount || "₹0")}</strong>` },
          ...(variables.totalProjectCost ? [{ label: "Total Project Cost", value: escapeHtml(variables.totalProjectCost) }] : []),
          ...(variables.paidToDate ? [{ label: "Paid to Date", value: escapeHtml(variables.paidToDate) }] : []),
          ...(variables.remainingBalance ? [{ label: "Remaining Balance Due", value: `<strong>${escapeHtml(variables.remainingBalance)}</strong>` }] : []),
          ...(variables.expectedCompletionDate ? [{ label: "Expected Completion", value: escapeHtml(variables.expectedCompletionDate) }] : []),
          { label: "Payment Date", value: nowStr },
          { label: "Project Code", value: escapeHtml(variables.projectCode || "N/A") },
          { label: "Support Phone", value: escapeHtml(supportPhone) },
          { label: "WhatsApp Support", value: escapeHtml(supportWhatsapp) },
        ],
        highlightBox: {
          title: "Need Assistance? Reach Us Anytime",
          content: `For any project or billing questions, call us at ${escapeHtml(supportPhone)} or message us on WhatsApp at ${escapeHtml(supportWhatsapp)}.`,
          variant: "success",
        },
        ctaButton: {
          text: "Download Invoice PDF",
          url: invoiceUrl,
        },
      });

      const text = renderEmailPlainText({
        title: "Congratulations! Payment Confirmed",
        referenceId: variables.paymentCode,
        greeting: variables.clientName || "Valued Client",
        paragraphs: [
          `Payment of ${variables.amount || "₹0"} verified for ${variables.projectName || "Project"}.`,
          ...(variables.remainingBalance ? [`Remaining Balance Due: ${variables.remainingBalance}`] : []),
          `Invoice PDF: ${invoiceUrl}`,
          `Support Phone & WhatsApp: ${supportPhone}`,
        ],
      });

      return { subject, html, text };
    }



    // ── 6. Employee & Department Management ──────────────────────────────────
    case "TASK_ASSIGNED": {
      const subject = `New Task Assigned to You — ${variables.taskTitle || "Axivon Workspace"}`;
      const html = renderEmailHtml({
        title: "New Task Assignment",
        previewText: `New task assigned: ${variables.taskTitle || ""}. Priority: ${variables.priority || "NORMAL"}.`,
        badge: { text: variables.priority || "NORMAL", variant: variables.priority === "URGENT" || variables.priority === "HIGH" ? "red" : "blue" },
        greeting: variables.employeeName || "Team Member",
        paragraphs: [
          `A new task has been assigned to you by <strong>${escapeHtml(variables.assignedBy || "Management")}</strong>.`,
        ],
        detailsTable: [
          { label: "Task Title", value: `<strong>${escapeHtml(variables.taskTitle || "N/A")}</strong>` },
          { label: "Priority", value: escapeHtml(variables.priority || "NORMAL") },
          { label: "Due Date", value: escapeHtml(variables.dueDate || "Not specified") },
          { label: "Project", value: escapeHtml(variables.projectName || "Internal Operations") },
        ],
        ctaButton: {
          text: "View Task & Begin Work",
          url: `${appUrl}/employee/tasks`,
        },
      });

      const text = renderEmailPlainText({
        title: "Task Assigned",
        greeting: variables.employeeName || "Team Member",
        paragraphs: [
          `Task assigned: ${variables.taskTitle || "N/A"}.`,
          `Priority: ${variables.priority || "NORMAL"}`,
          `Due: ${variables.dueDate || "N/A"}`,
        ],
      });

      return { subject, html, text };
    }



    case "LEAVE_REQUEST_SUBMITTED": {
      const subject = `New Leave Request — ${variables.employeeName || "Employee"}`;
      const html = renderEmailHtml({
        title: "Leave Application Submitted",
        previewText: `${variables.employeeName || "Employee"} submitted a leave request.`,
        badge: { text: "Pending Approval", variant: "amber" },
        greeting: variables.managerName || "Department Manager",
        paragraphs: [
          `<strong>${escapeHtml(variables.employeeName || "An employee")}</strong> has submitted a new leave application requiring your managerial review.`,
        ],
        detailsTable: [
          { label: "Employee Name", value: escapeHtml(variables.employeeName || "N/A") },
          { label: "Leave Type", value: escapeHtml(variables.leaveType || "CASUAL") },
          { label: "Start Date", value: escapeHtml(variables.startDate || "N/A") },
          { label: "End Date", value: escapeHtml(variables.endDate || "N/A") },
          { label: "Total Days", value: `${escapeHtml(variables.totalDays || "1")} Day(s)` },
        ],
        highlightBox: {
          title: "Reason Provided by Employee",
          content: escapeHtml(variables.reason || "No specific reason provided."),
          variant: "info",
        },
        ctaButton: {
          text: "Review & Decide in Manager Portal",
          url: `${appUrl}/manager/leaves`,
        },
      });

      const text = renderEmailPlainText({
        title: "Leave Request Submitted",
        greeting: variables.managerName || "Manager",
        paragraphs: [
          `${variables.employeeName || "Employee"} submitted a leave request for ${variables.totalDays || "1"} day(s).`,
          `Dates: ${variables.startDate || "N/A"} to ${variables.endDate || "N/A"}`,
        ],
      });

      return { subject, html, text };
    }



    case "LEAVE_APPROVED": {
      const subject = "Your Leave Request Has Been Approved — Axivon Technologies";
      const html = renderEmailHtml({
        title: "Leave Request Approved",
        previewText: "Your leave application has been approved by your department manager.",
        badge: { text: "Approved", variant: "emerald" },
        greeting: variables.employeeName || "Team Member",
        paragraphs: [
          "Your leave application has been <strong>approved</strong> by your department leadership.",
          "Your attendance and leave quota records have been updated accordingly.",
        ],
        detailsTable: [
          { label: "Leave Type", value: escapeHtml(variables.leaveType || "CASUAL") },
          { label: "Start Date", value: escapeHtml(variables.startDate || "N/A") },
          { label: "End Date", value: escapeHtml(variables.endDate || "N/A") },
          { label: "Approved By", value: escapeHtml(variables.managerName || "Department Manager") },
        ],
      });

      const text = renderEmailPlainText({
        title: "Leave Approved",
        greeting: variables.employeeName || "Team Member",
        paragraphs: ["Your leave application has been approved."],
      });

      return { subject, html, text };
    }



    case "LEAVE_REJECTED": {
      const subject = "Update on Your Leave Request — Axivon Technologies";
      const html = renderEmailHtml({
        title: "Leave Request Decision",
        previewText: "Your leave application could not be approved at this time.",
        badge: { text: "Rejected", variant: "red" },
        greeting: variables.employeeName || "Team Member",
        paragraphs: [
          "Your leave application could not be approved for the requested dates.",
        ],
        detailsTable: [
          { label: "Leave Type", value: escapeHtml(variables.leaveType || "CASUAL") },
          { label: "Dates Requested", value: `${escapeHtml(variables.startDate || "")} to ${escapeHtml(variables.endDate || "")}` },
          { label: "Reviewed By", value: escapeHtml(variables.managerName || "Management") },
        ],
        highlightBox: {
          title: "Manager Feedback / Note",
          content: escapeHtml(variables.reason || "Please consult with your department manager regarding project coverage."),
          variant: "alert",
        },
      });

      const text = renderEmailPlainText({
        title: "Leave Request Update",
        greeting: variables.employeeName || "Team Member",
        paragraphs: ["Your leave application could not be approved."],
      });

      return { subject, html, text };
    }



    // ── 7. Account & Security Events ─────────────────────────────────────────
    case "PASSWORD_RESET": {
      const expiresIn = variables.expiresIn || "30 minutes";
      const subject = "Password Reset Request — Axivon Technologies";
      const html = renderEmailHtml({
        title: "Password Reset Request",
        previewText: "A password reset request was initiated for your Axivon Technologies account.",
        badge: { text: "Security Action", variant: "amber" },
        greeting: variables.name || "User",
        paragraphs: [
          "We received a request to reset the password for your Axivon Technologies account.",
          "To choose a new confidential password, please click the secure link below:",
        ],
        detailsTable: [
          { label: "Account Holder", value: escapeHtml(variables.name || "User") },
          { label: "Link Validity", value: escapeHtml(expiresIn) },
        ],
        ctaButton: {
          text: "Reset Confidential Password",
          url: variables.resetLink || `${appUrl}/login`,
        },
        securityNote: `This single-use reset link expires in ${escapeHtml(expiresIn)}. If you did not initiate this request, your account may be compromised. Please contact ${CONTACT_CONFIG.email} immediately.`,
      });

      const text = renderEmailPlainText({
        title: "Password Reset Request",
        greeting: variables.name || "User",
        paragraphs: [
          "We received a request to reset your password.",
          `Reset Link: ${variables.resetLink || `${appUrl}/login`}`,
        ],
        securityNote: `Link expires in ${expiresIn}. If you did not request this, contact support immediately.`,
      });

      return { subject, html, text };
    }



    case "PASSWORD_CHANGED": {
      const subject = "Security Alert: Your Password Was Changed — Axivon Technologies";
      const html = renderEmailHtml({
        title: "Password Changed Successfully",
        previewText: "Your account password was recently updated.",
        badge: { text: "Security Alert", variant: "emerald" },
        greeting: variables.name || "User",
        paragraphs: [
          "This is a confirmation that the confidential password for your Axivon Technologies account was successfully changed on " + nowStr + ".",
          "If you made this change, you can safely disregard this email.",
        ],
        highlightBox: {
          title: "Did You Not Make This Change?",
          content: `If you did not authorize this change, please contact administration immediately at <strong>${CONTACT_CONFIG.email}</strong> or your company technical liaison to freeze access.`,
          variant: "alert",
        },
      });

      const text = renderEmailPlainText({
        title: "Password Changed",
        greeting: variables.name || "User",
        paragraphs: [
          `Your password was changed on ${nowStr}. If you did not do this, contact support immediately.`,
        ],
      });

      return { subject, html, text };
    }



    case "WELCOME_EMAIL": {
      const loginUrl = variables.loginUrl || `${appUrl}/login`;
      const subject = `Welcome ${variables.name || "Team Member"} to Axivon`;
      const details: Array<{ label: string; value: string }> = [];
      if (variables.email) {
        details.push({ label: "Login Email", value: `<strong style="font-family: monospace;">${escapeHtml(variables.email)}</strong>` });
      }
      if (variables.designation) {
        details.push({ label: "Designation", value: escapeHtml(variables.designation) });
      }
      if (variables.department) {
        details.push({ label: "Department", value: escapeHtml(variables.department) });
      }
      const html = renderEmailHtml({
        title: "Welcome to Axivon Technologies",
        previewText: "Your account is active.",
        badge: { text: "Account Ready", variant: "emerald" },
        greeting: variables.name || "Team Member",
        paragraphs: [
          "Welcome to Axivon Technologies! Your account has been provisioned and is ready for use.",
          variables.temporaryPassword
            ? "Sign in to your portal using the credentials below. You will be prompted to set your private password upon first sign-in."
            : "You can access your portal at any time to manage your tasks, projects, and collaboration.",
        ],
        ...(details.length > 0 ? { detailsTable: details } : {}),
        ...(variables.temporaryPassword
          ? {
              highlightBox: {
                title: "Temporary Login Password",
                content: `Temporary Password: <strong style="font-family: monospace; font-size: 15px; background: #e7e5e4; color: #1c1917; padding: 3px 8px; border-radius: 4px;">${escapeHtml(variables.temporaryPassword)}</strong><br /><span style="font-size: 12px; color: #57534e; display: inline-block; margin-top: 6px;">Please change this password immediately after logging in.</span>`,
                variant: "warning" as const,
              },
            }
          : {}),
        ctaButton: {
          text: "Log In to Your Portal",
          url: loginUrl,
        },
        ...(variables.temporaryPassword
          ? { securityNote: "Do not share your temporary password. Replace it with a strong private password immediately after login." }
          : {}),
      });
      const text = renderEmailPlainText({
        title: "Welcome to Axivon",
        greeting: variables.name || "Team Member",
        paragraphs: [
          "Welcome to Axivon Technologies! Your account has been provisioned.",
          ...(variables.email ? [`Login Email: ${variables.email}`] : []),
          ...(variables.temporaryPassword ? [`Temporary Password: ${variables.temporaryPassword} (change on first login)`] : []),
          `Log in here: ${loginUrl}`,
        ],
      });
      return { subject, html, text };
    }

    case "DEPARTMENT_MANAGER_INVITATION": {
      const loginUrl = variables.loginUrl || variables.link || `${appUrl}/login`;
      const deptName = variables.departmentName || variables.department || "Operations";
      const managerName = variables.name || "Department Manager";
      const subject = `Department Leadership Access: ${deptName} — Axivon Technologies`;
      const details: Array<{ label: string; value: string }> = [
        { label: "Department", value: `<strong>${escapeHtml(deptName)}</strong>` },
        { label: "Assigned Role", value: escapeHtml(variables.designation || `${deptName} Manager`) },
        ...(variables.email ? [{ label: "Login Email", value: `<strong style="font-family: monospace;">${escapeHtml(variables.email)}</strong>` }] : []),
        { label: "Manager Portal", value: `<a href="${escapeHtml(loginUrl)}" style="color: #176144; text-decoration: underline;">${escapeHtml(loginUrl)}</a>` },
      ];
      const html = renderEmailHtml({
        title: `${deptName} Leadership Invitation`,
        previewText: `You have been provisioned as Department Manager for ${deptName}.`,
        badge: { text: "Department Manager", variant: "emerald" },
        greeting: managerName,
        paragraphs: [
          `Your leadership account for the <strong>${escapeHtml(deptName)}</strong> department at Axivon Technologies has been configured.`,
          variables.temporaryPassword
            ? "Use the temporary password below to sign in for the first time; you will be prompted to set a confidential password immediately."
            : "Sign in to the Manager Portal to review team attendance, leave approvals, and assigned project tasks.",
        ],
        detailsTable: details,
        ...(variables.temporaryPassword
          ? {
              highlightBox: {
                title: "Initial Portal Password",
                content: `Temporary Password: <strong style="font-family: monospace; font-size: 15px; background: #e7e5e4; color: #1c1917; padding: 3px 8px; border-radius: 4px;">${escapeHtml(variables.temporaryPassword)}</strong><br /><span style="font-size: 12px; color: #57534e; display: inline-block; margin-top: 6px;">Please change this password immediately after your first sign-in.</span>`,
                variant: "warning" as const,
              },
            }
          : {}),
        ctaButton: {
          text: "Open Manager Portal",
          url: loginUrl,
        },
        ...(variables.temporaryPassword
          ? { securityNote: "Never share temporary credentials. Change your password upon initial login." }
          : {}),
      });
      const text = renderEmailPlainText({
        title: `${deptName} Department Manager Invitation`,
        greeting: managerName,
        paragraphs: [
          `You have been assigned to manage the ${deptName} department.`,
          ...(variables.email ? [`Login Email: ${variables.email}`] : []),
          ...(variables.temporaryPassword ? [`Temporary Password: ${variables.temporaryPassword} (change on first login)`] : []),
        ],
        ctaButton: { text: "Open Manager Portal", url: loginUrl },
      });
      return { subject, html, text };
    }

    case "CAREER_APPLICATION_STATUS_UPDATED": {
      const candidateName = variables.fullName || variables.name || "Applicant";
      const position = variables.position || "Open Role";
      const status = String(variables.status || "UNDER_REVIEW").toUpperCase();
      const statusLabels: Record<string, { label: string; variant: "emerald" | "amber" | "blue" | "red" | "gray"; copy: string }> = {
        UNDER_REVIEW: {
          label: "Under Review",
          variant: "blue",
          copy: `Your application for <strong>${escapeHtml(position)}</strong> is currently being reviewed by our engineering and talent leadership.`,
        },
        SHORTLISTED: {
          label: "Shortlisted",
          variant: "emerald",
          copy: `Congratulations! You have been shortlisted for the <strong>${escapeHtml(position)}</strong> role at Axivon Technologies. Our hiring team will reach out shortly with next steps.`,
        },
        INTERVIEW: {
          label: "Interview Stage",
          variant: "amber",
          copy: `Great news! Your application for <strong>${escapeHtml(position)}</strong> has advanced to the <strong>Interview stage</strong>. Watch your inbox for exact scheduling details.`,
        },
        SELECTED: {
          label: "Selected",
          variant: "emerald",
          copy: `Congratulations! You have been <strong>selected</strong> for the <strong>${escapeHtml(position)}</strong> position at Axivon Technologies. Formal onboarding / offer documentation will follow separately.`,
        },
        REJECTED: {
          label: "Application Closed",
          variant: "gray",
          copy: `Thank you for applying for the <strong>${escapeHtml(position)}</strong> position. While we are unable to move forward with your candidacy at this time, we appreciate the effort you put into applying.`,
        },
      };
      const meta = statusLabels[status] || statusLabels.UNDER_REVIEW;
      const subject = `Application Update (${meta.label}): ${position} — Axivon Technologies`;
      const html = renderEmailHtml({
        title: `Career Application: ${meta.label}`,
        previewText: `Status update for your ${position} application (${variables.applicationId || "Careers"}).`,
        badge: { text: meta.label, variant: meta.variant },
        referenceId: variables.applicationId,
        greeting: candidateName,
        paragraphs: [meta.copy],
        detailsTable: [
          { label: "Applied Position", value: escapeHtml(position) },
          { label: "Application Status", value: `<strong>${escapeHtml(meta.label)}</strong>` },
          ...(variables.applicationId ? [{ label: "Application ID", value: `<span style="font-family: monospace;">${escapeHtml(variables.applicationId)}</span>` }] : []),
          { label: "Updated On", value: nowStr },
        ],
        highlightBox: {
          title: "Need to Reach Hiring Support?",
          content: `For scheduling questions, write to <strong>${CONTACT_CONFIG.email}</strong> referencing your Application ID.`,
          variant: "info",
        },
      });
      const text = renderEmailPlainText({
        title: `Application Update: ${meta.label}`,
        referenceId: variables.applicationId,
        greeting: candidateName,
        paragraphs: [
          meta.copy.replace(/<[^>]+>/g, ""),
          `Applied Position: ${position}`,
          `Updated Status: ${meta.label}`,
        ],
      });
      return { subject, html, text };
    }



    case "EMAIL_CHANGE_VERIFICATION": {
      const subject = "Verify Your New Email Address — Axivon Technologies";
      const html = renderEmailHtml({
        title: "Verify Your Email Address",
        previewText: "Confirm your new email address for Axivon Technologies",
        greeting: variables.name || "Privileged User",
        paragraphs: [
          `You have requested to change the primary email address for your <strong>${escapeHtml(variables.role || "Axivon")}</strong> account to this email address.`,
          "To complete the verification process and activate this email address for future logins, click the verification button below:",
        ],
        ctaButton: {
          text: "Verify Email Address",
          url: variables.link || `${appUrl}/verify-email-change`,
        },
        securityNote: `This verification link is valid for 60 minutes and can only be used once. If you did not request this email change, please ignore this email or contact Axivon Security immediately at ${CONTACT_CONFIG.email}.`,
      });
      const text = renderEmailPlainText({
        title: "Verify Your Email Address",
        greeting: variables.name || "Privileged User",
        paragraphs: [
          `You have requested to change the primary email address for your ${variables.role || "Axivon"} account.`,
          `Verify your email by opening this link: ${variables.link}`,
          "This link will expire in 60 minutes.",
          "If you did not request this change, please contact Axivon Security.",
        ],
        ctaButton: {
          text: "Verify Email",
          url: variables.link || `${appUrl}/verify-email-change`,
        },
      });
      return { subject, html, text };
    }



    case "EMAIL_CHANGE_SECURITY_ALERT": {
      const subject = "SECURITY ALERT: Email Address Change Initiated — Axivon Technologies";
      const html = renderEmailHtml({
        title: "Security Notice: Email Change",
        previewText: "An email change has been requested for your Axivon account",
        greeting: variables.name || "User",
        paragraphs: [
          "An email change request was initiated on your Axivon account.",
          `Requested New Email: <strong>${escapeHtml(variables.newEmail || "New Address")}</strong>`,
          "Your current email will remain active until the new address is verified.",
        ],
        securityNote: `If you DID NOT request this change, please log in immediately and update your password, or contact Axivon Administration at ${CONTACT_CONFIG.email}.`,
      });
      const text = renderEmailPlainText({
        title: "Security Notice: Email Change",
        greeting: variables.name || "User",
        paragraphs: [
          "An email change request was initiated on your Axivon account.",
          `Requested New Email: ${variables.newEmail}`,
          "If you did not authorize this, contact Axivon Administration immediately.",
        ],
      });
      return { subject, html, text };
    }



    case "EMAIL_CHANGE_CONFIRMED": {
      const subject = "Email Address Updated Successfully — Axivon Technologies";
      const html = renderEmailHtml({
        title: "Email Change Confirmed",
        previewText: "Your Axivon account email address has been updated",
        greeting: variables.name || "User",
        paragraphs: [
          "Your email address has been successfully verified and updated.",
          `All future login sessions and account communications will be sent to <strong>${escapeHtml(variables.newEmail || "your new email")}</strong>.`,
        ],
        ctaButton: {
          text: "Log In to Portal",
          url: variables.link || `${appUrl}/login`,
        },
      });
      const text = renderEmailPlainText({
        title: "Email Change Confirmed",
        greeting: variables.name || "User",
        paragraphs: [
          `Your email address has been updated to ${variables.newEmail}.`,
          `Log in here: ${variables.link || `${appUrl}/login`}`,
        ],
      });
      return { subject, html, text };
    }



    case "CLIENT_ACCOUNT_CREATION":
    case "CLIENT_ACCOUNT_ACTIVATION": {
      const clientName = variables.name || variables.clientName || "Client";
      const subject =
        variables.title ||
        `Activate Your Axivon Client Portal — ${variables.projectName || "Axivon Technologies"}`;
      const activationLink =
        variables.activationLink ||
        variables.link ||
        `${appUrl}/client/activate?token=${variables.activationToken || ""}`;
      const html = renderEmailHtml({
        title: "Activate Your Axivon Client Portal",
        previewText: "Welcome to Axivon Technologies. Please activate your account to access your project dashboard.",
        greeting: clientName,
        badge: { text: "Portal Activation", variant: "emerald" },
        referenceId: variables.projectCode,
        paragraphs: [
          `Your project <strong>${escapeHtml(variables.projectName || "deliverables")}</strong> has officially commenced!`,
          `We have provisioned your dedicated <strong>AXIVON ONE Client Portal</strong> account. You can now access real-time milestone tracking, deliverables, technical reports, and commercial approvals.`,
          `Please set your secure password using the activation button below:`,
        ],
        ctaButton: {
          text: "Activate Client Portal Account",
          url: activationLink,
        },
        highlightBox: {
          title: "Account Security Notice",
          content:
            `This activation link is uniquely generated for your email and will expire after initial setup. If you did not commission this project, please notify ${CONTACT_CONFIG.email}.`,
          variant: "warning",
        },
      });

      const text = renderEmailPlainText({
        title: "Activate Your Axivon Client Portal",
        greeting: clientName,
        referenceId: variables.projectCode,
        paragraphs: [
          `Your project ${variables.projectName || "deliverables"} has officially commenced!`,
          `Activate your client portal account here: ${activationLink}`,
        ],
        ctaButton: {
          text: "Activate Account",
          url: activationLink,
        },
      });

      return { subject, html, text };
    }



    // ── 15. Employee & Intern Certificates ──────────────────────────────────
    case "CERTIFICATE_ISSUED": {
      const employeeName = variables.employeeName || variables.name || "Colleague";
      const certTitle = variables.title || variables.certificateTitle || "Certificate of Excellence";
      const certCode = variables.certificateCode || "AXV-CERT";
      const category = String(variables.category || "GENERAL").toUpperCase();
      const issueDate = variables.issuedAt || nowStr;
      const portalUrl = variables.portalUrl || `${appUrl}/employee/certificates`;

      const subject = `[Axivon Technologies] Official Certificate Issued — ${certTitle} [${certCode}]`;

      const keyValues = [
        { label: "Certificate Title", value: escapeHtml(certTitle) },
        { label: "Certificate ID", value: `<strong style="font-family: monospace;">${escapeHtml(certCode)}</strong>` },
        { label: "Category", value: escapeHtml(category) },
        { label: "Issue Date", value: escapeHtml(issueDate) },
      ];

      if (variables.description) {
        keyValues.push({ label: "Remarks / Scope", value: escapeHtml(variables.description) });
      }

      const html = renderEmailHtml({
        title: "Official Certificate Issued",
        previewText: `Congratulations ${employeeName}, your official certificate for ${certTitle} has been issued.`,
        greeting: employeeName,
        badge: { text: category, variant: "emerald" },
        referenceId: certCode,
        paragraphs: [
          `We are pleased to present your official <strong>${escapeHtml(certTitle)}</strong> from Axivon Technologies.`,
          "Your certificate has been archived in your Axivon Portal and is ready for download and verification.",
        ],
        detailsTable: keyValues,
        ctaButton: {
          text: "View & Download Certificate",
          url: portalUrl,
        },
        highlightBox: {
          title: "Authentic Digital Credential",
          content:
            `This certificate is a verified credential from Axivon Technologies. Quote Certificate ID <strong>${escapeHtml(certCode)}</strong> on your resume, LinkedIn profile, or portfolio.`,
          variant: "info",
        },
      });

      const text = renderEmailPlainText({
        title: "Official Certificate Issued",
        greeting: employeeName,
        referenceId: certCode,
        paragraphs: [
          `Congratulations! Your official certificate for "${certTitle}" (${category}) has been issued by Axivon Technologies on ${issueDate}.`,
          `Certificate ID: ${certCode}`,
          `View and download it from your portal here: ${portalUrl}`,
        ],
        ctaButton: {
          text: "View Certificate in Portal",
          url: portalUrl,
        },
      });

      return { subject, html, text };
    }

    case "INTERNSHIP_OFFER_LETTER": {
      const candidateName = variables.candidateName || "Candidate";
      const designation = variables.designation || "Engineering Intern";
      const referenceNumber = variables.referenceNumber || "AXV/IOL/HR/2026";
      const startDate = variables.startDate || "";
      const endDate = variables.endDate || "";
      const title = variables.isInternship === false ? "Offer letter" : "Internship offer letter";
      const subject = `${title} for ${designation} (${referenceNumber}) | Axivon Technologies`;
      const message = [
        `We are pleased to offer you the position of ${designation} at Axivon Technologies.`,
        `Your start date is ${startDate} and your end date is ${endDate}.`,
        "Your official offer letter PDF is attached to this email. Please reply directly to confirm acceptance and your start date.",
      ];
      const detailsTable = [
        { label: "Reference Number", value: `<strong style="font-family: monospace;">${escapeHtml(referenceNumber)}</strong>` },
        { label: "Role / Track", value: `<strong>${escapeHtml(designation)}</strong>` },
        ...(startDate ? [{ label: "Start Date", value: escapeHtml(startDate) }] : []),
        ...(endDate ? [{ label: "End Date", value: escapeHtml(endDate) }] : []),
      ];
      const html = renderEmailHtml({
        title,
        previewText: `${title} for ${designation} (${referenceNumber}).`,
        badge: { text: "Offer Letter Attached", variant: "emerald" },
        greeting: candidateName,
        referenceId: referenceNumber,
        paragraphs: message.map((line) => escapeHtml(line)),
        detailsTable,
        highlightBox: {
          title: "How to Accept Your Offer",
          content: `Review the attached PDF carefully and reply to <strong>${CONTACT_CONFIG.email}</strong> to confirm acceptance and joining readiness.`,
          variant: "success",
        },
        ctaButton: variables.portalUrl ? { text: "Open intern portal", url: variables.portalUrl } : undefined,
      });
      const text = renderEmailPlainText({
        title,
        greeting: candidateName,
        referenceId: referenceNumber,
        paragraphs: message,
        ctaButton: variables.portalUrl ? { text: "Open intern portal", url: variables.portalUrl } : undefined,
      });
      return { subject, html, text };
    }

    // ── Default Fallback ─────────────────────────────────────────────────────
    case "GENERAL_NOTIFICATION":
    case "GENERIC_NOTIFICATION":
    default: {
      const action = variables.link || variables.actionUrl;
      const url = typeof action === "string" && action.startsWith("/") ? appUrl + action : action;
      const subject = variables.title || "Notification from Axivon Technologies";
      const message = variables.message || "You have a new update regarding your Axivon Technologies services.";
      const html = renderEmailHtml({
        title: variables.title || "Axivon Notification",
        paragraphs: [escapeHtml(message)],
        ctaButton: url
          ? { text: "View in Axivon Portal", url }
          : undefined,
      });

      const text = renderEmailPlainText({
        title: variables.title || "Axivon Notification",
        paragraphs: [message],
        ctaButton: url
          ? { text: "View Details", url }
          : undefined,
      });

      return { subject, html, text };
    }


  }
}
