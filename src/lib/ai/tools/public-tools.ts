import { db } from "@/lib/db";
import { PRICING_PACKAGES } from "@/config/pricing";
import { dispatchEmailWithStatus, getEmailConfig } from "@/lib/email/dispatch";
import { getAppUrl } from "@/config/website-url";
import { AIToolDefinition, AIToolResult, AIWorkerContext } from "@/lib/ai/types";

/**
 * Public Tool: get_company_info
 * Accessible by: GUEST and all authenticated roles.
 * Returns grounded facts about Axivon Technologies, official registrations, pricing, and portfolio.
 */
export const getCompanyInfoTool: AIToolDefinition = {
  name: "get_company_info",
  description:
    "Retrieve verified company facts, official MSME Udyam registration, office locations, core engineering services, public pricing packages, and published portfolio projects.",
  parameters: {
    type: "OBJECT",
    properties: {
      topic: {
        type: "STRING",
        description: "Optional topic filter: 'general', 'services', 'pricing', 'portfolio', or 'legal'.",
      },
    },
  },
  roles: [
    "GUEST",
    "CLIENT",
    "EMPLOYEE",
    "MANAGER",
    "HR",
    "ADMIN",
    "FOUNDER",
    "CO_FOUNDER",
  ],
  isMutating: false,
  execute: async (params: { topic?: string }, _ctx: AIWorkerContext): Promise<AIToolResult> => {
    try {
      let portfolioProjects: Array<{ title: string; category: string; description: string }> = [];
      try {
        if (db?.portfolioProject?.findMany) {
          const projects = await db.portfolioProject.findMany({
            select: {
              title: true,
              category: true,
              shortDescription: true,
            },
            take: 6,
            orderBy: { createdAt: "desc" },
          });
          portfolioProjects = projects.map((p) => ({
            title: p.title,
            category: p.category,
            description: p.shortDescription,
          }));
        } else if (db?.projectLibraryItem?.findMany) {
          const items = await db.projectLibraryItem.findMany({
            select: {
              name: true,
              category: true,
              projectType: true,
            },
            take: 6,
            orderBy: { createdAt: "desc" },
          });
          portfolioProjects = items.map((i) => ({
            title: i.name,
            category: i.category,
            description: i.projectType || i.category,
          }));
        }
      } catch (dbErr) {
        console.warn("[get_company_info] Portfolio lookup fallback:", dbErr);
      }

      const pricingOverview = PRICING_PACKAGES.map((pkg: any) => ({
        name: pkg.name,
        tagline: pkg.tagline,
        priceINR: pkg.price !== null ? `₹${pkg.price.toLocaleString("en-IN")}` : "Custom Quote",
        deliveryTime: pkg.inclusions.deliveryTime,
        revisions: pkg.inclusions.revisions,
        summary: pkg.summary,
      }));

      const companyData = {
        companyName: "Axivon Technologies Private Limited",
        shortName: "Axivon Technologies",
        tagline: "Engineering Modern Software, AI Systems & Scalable Digital Products",
        msmeRegistration: "UDYAM-BR-37-0082493",
        headquarters: "Vaishali & Patna, Bihar, India (Pan-India Digital Delivery)",
        officialWebsite: "https://axivontech.in",
        contactEmail: "info@axivontech.in",
        contactPhone: "+91 9473263768 / +91 91572 26367",
        services: [
          "Website Development (Next.js, TypeScript, Tailwind CSS)",
          "Mobile App Development (React Native, iOS, Android, Flutter)",
          "Custom Software & Enterprise SaaS Systems",
          "AI Solutions & Process Automation (LLM APIs, Chatbots, Agents)",
          "Cloud & DevOps Architecture (AWS, Vercel, Supabase, PostgreSQL)",
          "Robotics & Embedded IoT Telemetry",
          "UI/UX Design & Prototyping (Figma)",
          "SEO Optimization & Digital Performance Marketing",
        ],
        pricingPackages: pricingOverview,
        featuredPortfolio: portfolioProjects,
        operatingModel:
          "Agile milestone-based sprints, full intellectual property ownership, zero vendor lock-in, and transparent direct-engineer communication.",
      };

      const lines = [
        `### 🏢 ${companyData.companyName}`,
        `* **Registration (MSME):** \`${companyData.msmeRegistration}\``,
        `* **Headquarters:** ${companyData.headquarters}`,
        `* **Website:** [${companyData.officialWebsite}](${companyData.officialWebsite})`,
        `* **Contact:** ${companyData.contactEmail} | ${companyData.contactPhone}`,
        "",
        "#### 💼 Starting Engineering Packages",
        ...companyData.pricingPackages.map(
          (p: any) => `- **${p.name}:** Starting at **${p.priceINR}** — *${p.summary}*`
        ),
      ];

      return {
        success: true,
        message: lines.join("\n"),
        data: companyData,
      };
    } catch (err: any) {
      return {
        success: false,
        error: `Failed to retrieve company information: ${err?.message || "Unknown error"}`,
      };
    }
  },
};

/**
 * Public Tool: capture_lead
 * Accessible by: GUEST and all authenticated roles.
 * Creates a real Lead record in Prisma CRM and non-blockingly dispatches instant confirmation emails.
 */
export const captureLeadTool: AIToolDefinition = {
  name: "capture_lead",
  description:
    "Capture and validate a new prospective client lead. Creates a verified CRM Lead record and triggers automated email dispatch to the lead and Axivon management.",
  parameters: {
    type: "OBJECT",
    properties: {
      name: { type: "STRING", description: "Full name of the contact person." },
      email: { type: "STRING", description: "Valid corporate or personal email address." },
      phone: { type: "STRING", description: "Direct telephone or WhatsApp phone number." },
      requirement: {
        type: "STRING",
        description: "Summary of the project requirement, desired software, or business problem.",
      },
      budget: {
        type: "STRING",
        description: "Optional estimated budget or price range in INR (e.g. '50000', '1-2 Lakhs').",
      },
      company: {
        type: "STRING",
        description: "Optional company, brand, or institution name.",
      },
    },
    required: ["name", "email", "phone", "requirement"],
  },
  roles: [
    "GUEST",
    "CLIENT",
    "EMPLOYEE",
    "MANAGER",
    "HR",
    "ADMIN",
    "FOUNDER",
    "CO_FOUNDER",
  ],
  isMutating: true,
  execute: async (
    params: {
      name: string;
      email: string;
      phone: string;
      requirement: string;
      budget?: string | number;
      company?: string;
    },
    ctx: AIWorkerContext
  ): Promise<AIToolResult> => {
    const { name, email, phone, budget, company } = params;
    const requirement =
      params.requirement ||
      (params as any).message ||
      (params as any).projectType ||
      "";

    if (!name || typeof name !== "string" || !name.trim()) {
      return { success: false, error: "Contact name is required." };
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || typeof email !== "string" || !emailRegex.test(email.trim())) {
      return { success: false, error: "A valid email address is required." };
    }
    if (!phone || typeof phone !== "string" || phone.trim().length < 6) {
      return { success: false, error: "A valid contact phone number is required." };
    }
    if (!requirement || typeof requirement !== "string" || !requirement.trim()) {
      return { success: false, error: "Project requirement details are required." };
    }

    try {
      const normalizedEmail = email.trim().toLowerCase();
      const todayStr = new Date().toISOString().replace(/-/g, "").slice(0, 8);

      let countToday = 0;
      if (db?.lead?.count) {
        countToday = await db.lead.count({
          where: { leadCode: { startsWith: `LD-${todayStr}` } },
        });
      }
      const leadCode = `LD-${todayStr}-${String(countToday + 1).padStart(4, "0")}`;

      let parsedBudget: number | null = null;
      if (typeof budget === "number") {
        parsedBudget = budget;
      } else if (typeof budget === "string") {
        const clean = budget.replace(/[^0-9.]/g, "");
        if (clean) parsedBudget = parseFloat(clean);
      }

      // Check duplicates within 30 days
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      let existingLead: any = null;
      if (db?.lead?.findFirst) {
        existingLead = await db.lead.findFirst({
          where: {
            createdAt: { gte: thirtyDaysAgo },
            OR: [{ email: normalizedEmail }, { phone: phone.trim() }],
          },
        });
      }

      let createdLead: any = null;
      if (db?.lead?.create) {
        createdLead = await db.lead.create({
          data: {
            leadCode,
            name: name.trim(),
            email: normalizedEmail,
            phone: phone.trim(),
            companyName: company?.trim() || null,
            businessNeed: requirement.trim(),
            message: requirement.trim(),
            serviceInterest: "Website AI Chatbot",
            budget: parsedBudget,
            source: "WEBSITE_CHATBOT",
            status: "NEW",
            qualificationStatus: "UNQUALIFIED",
            isDuplicate: Boolean(existingLead),
            duplicateReason: existingLead ? `Matched previous lead ${existingLead.leadCode}` : null,
          },
        });
      }

      // 1. Notify Administrators in-app
      try {
        if (db?.user?.findMany && db?.notification?.createMany && createdLead) {
          const admins = await db.user.findMany({
            where: {
              status: "ACTIVE",
              userRoles: {
                some: {
                  role: { name: { in: ["ADMIN", "FOUNDER", "CO_FOUNDER", "HR"] } },
                },
              },
            },
            select: { id: true },
          });

          if (admins.length > 0) {
            await db.notification.createMany({
              data: admins.map((adm) => ({
                userId: adm.id,
                type: "NEW_LEAD",
                title: `AI Chatbot Lead: ${name.trim()}`,
                message: `${company ? `${company} — ` : ""}${requirement.slice(0, 80)} (${leadCode})`,
                link: `/admin/crm/leads/${createdLead.id}`,
                priority: "HIGH",
              })),
            });
          }
        }
      } catch (notifErr) {
        console.warn("[capture_lead] Non-blocking in-app notification warning:", notifErr);
      }

      let emailSent = false;
      try {
        const emailConfig = getEmailConfig();
        const emailsToDispatch = [
          // 2a. Internal Team Alert
          {
            to: emailConfig.internalNotificationEmail,
            templateKey: "CONTACT_ENQUIRY_RECEIVED",
            eventKey: `lead_internal:${leadCode}`,
            type: "INQUIRY_RECEIVED" as const,
            variables: {
              name: name.trim(),
              email: normalizedEmail,
              phone: phone.trim(),
              company: company?.trim() || "Independent",
              service: "Website AI Chatbot Lead",
              message: requirement.trim(),
              source: "WEBSITE_CHATBOT",
              leadCode,
              link: `${getAppUrl()}/admin/crm/leads/${createdLead?.id || leadCode}`,
            },
            metadata: {
              leadId: createdLead?.id,
              leadCode,
              type: "INTERNAL_LEAD_ALERT",
            },
          },
          // 2b. Lead Acknowledgement Email
          {
            to: normalizedEmail,
            templateKey: "CONTACT_ENQUIRY_ACK",
            eventKey: `lead_ack:${leadCode}`,
            type: "INQUIRY_RECEIVED" as const,
            variables: {
              name: name.trim(),
              email: normalizedEmail,
              phone: phone.trim(),
              service: "Custom Software & Technology Consultation",
              leadCode,
            },
            metadata: {
              leadId: createdLead?.id,
              leadCode,
              type: "CLIENT_LEAD_ACK",
            },
          },
        ];

        const [, acknowledgment] = await Promise.all(emailsToDispatch.map(email => dispatchEmailWithStatus(email)));
        emailSent = acknowledgment.emailSent;
      } catch (emailErr) {
        console.error("[capture_lead] Non-blocking email dispatch warning:", emailErr);
      }

      return {
        success: true,
        message: `Your inquiry has been registered under reference ${leadCode}. Our engineering team will review your specifications and reach out within 24 hours.`,
        data: {
          leadCode,
          leadId: createdLead?.id,
          name: name.trim(),
          email: normalizedEmail,
          emailSent,
        },
        actionCard: {
          type: "LEAD_CAPTURED",
          leadCode,
          emailSent,
          leadId: createdLead?.id,
        },
      };
    } catch (err: any) {
      console.error("[capture_lead] Lead creation failed:", err);
      return {
        success: false,
        error: `Failed to save lead: ${err?.message || "Internal database error"}`,
      };
    }
  },
};
