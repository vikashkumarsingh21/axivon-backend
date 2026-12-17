import { DEFAULT_GEMINI_MODEL } from "../../config/runtime";
import { getSystemPromptForRole } from "./prompts";
import { executeTool, getToolsForRole } from "./tools/registry";
import {
  AIActionCard,
  AIRole,
  AIWorkerContext,
  AIWorkerResponse,
} from "./types";
import {
  getPublishedKnowledge,
  searchKnowledge,
  detectIntent,
} from "@/lib/chatbot/knowledge-base";

export interface RunAIWorkerOptions {
  message: string;
  history?: Array<{ role: "user" | "model" | "assistant"; content: string }>;
  session?: {
    userId?: string;
    id?: string;
    email?: string;
    name?: string;
    role?: string;
  } | null;
  ipAddress?: string;
  userAgent?: string;
  conversationId?: string;
}

export function resolveRole(session?: any): AIRole {
  if (!session || !session.userId) return "GUEST";
  const r = String(session.role || "").toUpperCase();
  if (r === "ADMIN") return "ADMIN";
  if (r === "FOUNDER") return "FOUNDER";
  if (r === "CO_FOUNDER") return "CO_FOUNDER";
  if (r === "CLIENT") return "CLIENT";
  if (r === "EMPLOYEE") return "EMPLOYEE";
  if (r === "MANAGER") return "MANAGER";
  if (r === "HR") return "HR";
  return "GUEST";
}

export async function runCompanyAIWorker(
  options: RunAIWorkerOptions
): Promise<AIWorkerResponse> {
  const {
    message,
    history = [],
    session,
    ipAddress = "127.0.0.1",
    userAgent = "unknown",
    conversationId,
  } = options;

  const role = resolveRole(session);
  const ctx: AIWorkerContext = {
    role,
    userId: session?.userId,
    userEmail: session?.email,
    userName: session?.name || (role === "GUEST" ? "Guest Visitor" : "Team Member"),
    ipAddress,
    userAgent,
  };

  const allowedTools = getToolsForRole(role);
  const actionCards: AIActionCard[] = [];
  const toolsExecuted: string[] = [];

  const apiKey =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_AI_API_KEY ||
    process.env.GOOGLE_API_KEY;

  const modelName =
    process.env.CHATBOT_MODEL || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;

  // Try executing with Gemini Function Calling if API key exists
  if (apiKey) {
    try {
      const { GoogleGenerativeAI } = await import("@google/generative-ai");
      const genAI = new GoogleGenerativeAI(apiKey);

      const functionDeclarations = allowedTools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: {
          type: "object" as any,
          properties: t.parameters.properties,
          required: t.parameters.required || [],
        },
      }));

      const model = genAI.getGenerativeModel({
        model: modelName,
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 800,
        },
        tools: functionDeclarations.length > 0 ? [{ functionDeclarations }] : undefined,
      });

      const systemInstruction = getSystemPromptForRole(ctx);

      const formattedHistory = history.slice(-6).map((msg) => ({
        role: msg.role === "assistant" || msg.role === "model" ? "model" : "user",
        parts: [{ text: msg.content }],
      }));

      const chat = model.startChat({
        systemInstruction,
        history: formattedHistory,
      });

      // 8-second execution budget for Vercel Hobby 10s ceiling
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Gemini AI request timed out after 8000ms")), 8000)
      );

      const geminiPromise = chat.sendMessage(message);
      const result: any = await Promise.race([geminiPromise, timeoutPromise]);

      const functionCalls = result?.response?.functionCalls?.();

      if (functionCalls && functionCalls.length > 0) {
        for (const call of functionCalls) {
          const toolName = call.name;
          const toolArgs = call.args || {};

          toolsExecuted.push(toolName);
          const toolResult = await executeTool(toolName, toolArgs, ctx);

          if (toolResult.actionCard) {
            actionCards.push(toolResult.actionCard);
          }

          // Send function result back to model for final text summary
          try {
            const followUpPromise = chat.sendMessage([
              {
                functionResponse: {
                  name: toolName,
                  response: {
                    success: toolResult.success,
                    output:
                      toolResult.message ||
                      JSON.stringify(toolResult.data || toolResult.error || "Done"),
                  },
                },
              },
            ]);

            const followUpResult: any = await Promise.race([followUpPromise, timeoutPromise]);
            const finalReply = followUpResult?.response?.text?.();
            if (finalReply) {
              return {
                reply: finalReply,
                role,
                actionCards,
                toolsExecuted,
                engineUsed: "GEMINI",
                conversationId,
              };
            }
          } catch (followUpErr) {
            // If follow-up text formatting fails, return tool's direct message
            if (toolResult.message) {
              return {
                reply: toolResult.message,
                role,
                actionCards,
                toolsExecuted,
                engineUsed: "GEMINI",
                conversationId,
              };
            }
          }
        }
      }

      const reply = result?.response?.text?.();
      if (reply) {
        return {
          reply,
          role,
          actionCards,
          toolsExecuted,
          engineUsed: "GEMINI",
          conversationId,
        };
      }
    } catch (geminiError: any) {
      console.warn("[Company AI Worker] Gemini call failed or timed out, executing local fallback:", geminiError?.message);
    }
  }

  // Resilient Local Fallback Engine
  return await runLocalFallback(message, ctx, conversationId);
}

/**
 * Intelligent, grounded local fallback engine when LLM is unavailable, offline, or timed out.
 */
async function runLocalFallback(
  message: string,
  ctx: AIWorkerContext,
  conversationId?: string
): Promise<AIWorkerResponse> {
  const m = message.toLowerCase();
  const actionCards: AIActionCard[] = [];
  const toolsExecuted: string[] = [];

  // 1. Role: GUEST
  if (ctx.role === "GUEST") {
    // Check if user is sharing contact info or requesting a quote
    const emailMatch = message.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    const phoneMatch = message.match(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}|\b\d{10}\b/);

    if (emailMatch || (phoneMatch && (m.includes("call") || m.includes("quote") || m.includes("hire") || m.includes("project")))) {
      const email = emailMatch ? emailMatch[0] : "";
      const phone = phoneMatch ? phoneMatch[0] : "";
      const name = "Website Visitor";

      toolsExecuted.push("capture_lead");
      const leadRes = await executeTool(
        "capture_lead",
        {
          name,
          email,
          phone,
          projectType: m.includes("mobile") ? "Mobile App" : m.includes("ai") ? "AI Automation" : "Custom Software",
          message,
        },
        ctx
      );

      if (leadRes.actionCard) actionCards.push(leadRes.actionCard);

      return {
        reply:
          leadRes.message ||
          "Thank you! Your inquiry has been registered with our engineering team. We will review your project details and get back to you within 24 hours.",
        role: ctx.role,
        actionCards,
        toolsExecuted,
        engineUsed: "LOCAL_FALLBACK",
        conversationId,
      };
    }

    // Check published database knowledge first
    try {
      const publishedDocs = await getPublishedKnowledge();
      if (publishedDocs && publishedDocs.length > 0) {
        const matches = searchKnowledge(message, publishedDocs, 3);
        const bestMatch = matches[0];
        if (bestMatch && bestMatch.score >= 5) {
          let replyText = bestMatch.entry.content;
          if (bestMatch.entry.sourceReference) {
            replyText += `\n\n*Reference: [View Details](https://axivontech.in${bestMatch.entry.sourceReference})*`;
          }
          return {
            reply: replyText,
            role: ctx.role,
            actionCards,
            toolsExecuted,
            engineUsed: "LOCAL_FALLBACK",
            conversationId,
          };
        }
      }
    } catch (kErr) {
      console.warn("[runLocalFallback] Knowledge lookup error:", kErr);
    }

    const intent = detectIntent(message);
    const isGreeting = /\b(hi|hello|hey|greetings)\b/i.test(m);
    if (
      intent === "UNKNOWN" &&
      !m.includes("axivon") &&
      !m.includes("company") &&
      !m.includes("service") &&
      !m.includes("package") &&
      !m.includes("pricing") &&
      !m.includes("who are you") &&
      !isGreeting
    ) {
      return {
        reply:
          "I don't have verified information in my approved knowledge base to answer that specific question accurately.\n\n" +
          "For authoritative assistance, please connect directly with our team:\n" +
          "📧 **Email**: info@axivontech.in\n" +
          "📞 **WhatsApp / Call**: +91 9473263768 (https://wa.me/919473263768)\n" +
          "🌐 **Inquiry Form**: https://axivontech.in/contact",
        role: ctx.role,
        actionCards,
        toolsExecuted,
        engineUsed: "LOCAL_FALLBACK",
        conversationId,
      };
    }

    // Default company inquiry
    toolsExecuted.push("get_company_info");
    const infoRes = await executeTool("get_company_info", {}, ctx);

    return {
      reply:
        infoRes.message ||
        "Axivon Technologies is an elite software & AI engineering agency headquartered in Vaishali & Patna, Bihar, India. How can we help you build your digital product?",
      role: ctx.role,
      actionCards,
      toolsExecuted,
      engineUsed: "LOCAL_FALLBACK",
      conversationId,
    };
  }

  // 2. Role: CLIENT
  if (ctx.role === "CLIENT") {
    if (m.includes("project") || m.includes("milestone") || m.includes("status") || m.includes("progress")) {
      toolsExecuted.push("get_my_projects");
      const res = await executeTool("get_my_projects", {}, ctx);
      if (res.actionCard) actionCards.push(res.actionCard);
      return {
        reply: res.message || "Here are your active projects and milestones with Axivon Technologies.",
        role: ctx.role,
        actionCards,
        toolsExecuted,
        engineUsed: "LOCAL_FALLBACK",
        conversationId,
      };
    }

    if (
      m.includes("document") ||
      m.includes("invoice") ||
      m.includes("contract") ||
      m.includes("payment") ||
      m.includes("bill") ||
      m.includes("pay")
    ) {
      toolsExecuted.push("get_my_documents");
      const res = await executeTool("get_my_documents", {}, ctx);
      if (res.actionCard) actionCards.push(res.actionCard);
      return {
        reply: res.message || "Here are your contracts, invoices, and checkout links.",
        role: ctx.role,
        actionCards,
        toolsExecuted,
        engineUsed: "LOCAL_FALLBACK",
        conversationId,
      };
    }

    if (m.includes("bug") || m.includes("issue") || m.includes("ticket") || m.includes("support")) {
      return {
        reply:
          "To report a bug or create a support ticket, please describe the title and details of the issue, and mention your project title or ID. You can also view and raise tickets from your [Client Portal](/client/projects).",
        role: ctx.role,
        actionCards,
        toolsExecuted,
        engineUsed: "LOCAL_FALLBACK",
        conversationId,
      };
    }

    // Default client greeting
    return {
      reply: `Hello ${ctx.userName || "Client"}! I am your Axivon Client Concierge. You can ask me about:
- Your active project milestones and timeline (\`get_my_projects\`)
- Invoices, signed contracts, or payment links (\`get_my_documents\`)
- Raising a QA issue or support ticket (\`create_support_ticket\`)`,
      role: ctx.role,
      actionCards,
      toolsExecuted,
      engineUsed: "LOCAL_FALLBACK",
      conversationId,
    };
  }

  // 3. Role: EMPLOYEE / MANAGER / HR
  if (["EMPLOYEE", "MANAGER", "HR"].includes(ctx.role)) {
    if (m.includes("attendance") || m.includes("check in") || m.includes("check out") || m.includes("mark")) {
      const mode = m.includes("out") ? "CHECK_OUT" : "CHECK_IN";
      toolsExecuted.push("mark_attendance");
      const res = await executeTool("mark_attendance", { mode }, ctx);
      if (res.actionCard) actionCards.push(res.actionCard);
      return {
        reply: res.message || res.error || "Attendance processed.",
        role: ctx.role,
        actionCards,
        toolsExecuted,
        engineUsed: "LOCAL_FALLBACK",
        conversationId,
      };
    }

    if (m.includes("task") || m.includes("todo") || m.includes("work") || m.includes("sprint")) {
      toolsExecuted.push("get_my_tasks");
      const res = await executeTool("get_my_tasks", {}, ctx);
      if (res.actionCard) actionCards.push(res.actionCard);
      return {
        reply: res.message || "Here is your task backlog.",
        role: ctx.role,
        actionCards,
        toolsExecuted,
        engineUsed: "LOCAL_FALLBACK",
        conversationId,
      };
    }

    if (m.includes("certificate") || m.includes("internship") || m.includes("letter") || m.includes("credential")) {
      toolsExecuted.push("get_my_certificates");
      const res = await executeTool("get_my_certificates", {}, ctx);
      if (res.actionCard) actionCards.push(res.actionCard);
      return {
        reply: res.message || "Here are your verified employee and internship certificates.",
        role: ctx.role,
        actionCards,
        toolsExecuted,
        engineUsed: "LOCAL_FALLBACK",
        conversationId,
      };
    }

    if (m.includes("report") || m.includes("eod") || m.includes("summary")) {
      return {
        reply:
          "To submit your daily work report, please provide: **Summary**, **Work Performed**, and optionally **Hours Worked** (e.g. `Summary: Completed auth API | Work: Implemented JWT verification | Hours: 7.5`). You can also submit directly from [Employee Work Reports](/employee/reports).",
        role: ctx.role,
        actionCards,
        toolsExecuted,
        engineUsed: "LOCAL_FALLBACK",
        conversationId,
      };
    }

    return {
      reply: `Hello ${ctx.userName || "Team Member"}! I am your Workplace Productivity Assistant. I can help you:
- Mark your daily attendance (\`Check-In\` or \`Check-Out\`)
- View your active sprint tasks (\`get_my_tasks\`)
- Submit your daily work report (\`submit_work_report\`)
- Download your certificates and letters (\`get_my_certificates\`)`,
      role: ctx.role,
      actionCards,
      toolsExecuted,
      engineUsed: "LOCAL_FALLBACK",
      conversationId,
    };
  }

  // 4. Role: ADMIN / FOUNDER / CO_FOUNDER
  if (["ADMIN", "FOUNDER", "CO_FOUNDER"].includes(ctx.role)) {
    if (
      m.includes("pulse") ||
      m.includes("vitals") ||
      m.includes("overview") ||
      m.includes("today") ||
      m.includes("stats") ||
      m.includes("metrics")
    ) {
      toolsExecuted.push("get_company_pulse");
      const res = await executeTool("get_company_pulse", {}, ctx);
      if (res.actionCard) actionCards.push(res.actionCard);
      return {
        reply: res.message || "Here are today's operational vitals.",
        role: ctx.role,
        actionCards,
        toolsExecuted,
        engineUsed: "LOCAL_FALLBACK",
        conversationId,
      };
    }

    if (m.includes("search") || m.includes("find") || m.includes("crm")) {
      const query = message.replace(/search|find|crm|for|records/gi, "").trim();
      if (query.length > 1) {
        toolsExecuted.push("search_crm");
        const res = await executeTool("search_crm", { query }, ctx);
        if (res.actionCard) actionCards.push(res.actionCard);
        return {
          reply: res.message || `Results for ${query}:`,
          role: ctx.role,
          actionCards,
          toolsExecuted,
          engineUsed: "LOCAL_FALLBACK",
          conversationId,
        };
      }
    }

    return {
      reply: `Welcome ${ctx.userName || "Leader"}! As Executive Co-Pilot, I can provide:
- Real-time operational vitals: attendance, new leads, pending reports (\`get_company_pulse\`)
- Global CRM lookups for Leads, Clients, and Projects (\`search_crm\`)
- Administrative insights across operations.`,
      role: ctx.role,
      actionCards,
      toolsExecuted,
      engineUsed: "LOCAL_FALLBACK",
      conversationId,
    };
  }

  return {
    reply: "How may I assist you today with Axivon Technologies?",
    role: ctx.role,
    actionCards,
    toolsExecuted,
    engineUsed: "LOCAL_FALLBACK",
    conversationId,
  };
}
