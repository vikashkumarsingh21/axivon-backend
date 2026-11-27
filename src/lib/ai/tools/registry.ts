import { db } from "@/lib/db";
import { AIToolDefinition, AIToolResult, AIRole, AIWorkerContext } from "@/lib/ai/types";
import { getCompanyInfoTool, captureLeadTool } from "./public-tools";
import { getMyProjectsTool, getMyDocumentsTool, createSupportTicketTool } from "./client-tools";
import {
  markAttendanceTool,
  getMyTasksTool,
  submitWorkReportTool,
  getMyCertificatesTool,
} from "./employee-tools";
import { getCompanyPulseTool, searchCrmTool } from "./admin-tools";

export const ALL_TOOLS: AIToolDefinition[] = [
  // Public Tools
  getCompanyInfoTool,
  captureLeadTool,

  // Client Tools
  getMyProjectsTool,
  getMyDocumentsTool,
  createSupportTicketTool,

  // Employee Tools
  markAttendanceTool,
  getMyTasksTool,
  submitWorkReportTool,
  getMyCertificatesTool,

  // Admin Tools
  getCompanyPulseTool,
  searchCrmTool,
];

const TOOL_MAP = new Map<string, AIToolDefinition>(
  ALL_TOOLS.map((t) => [t.name, t])
);

/**
 * Returns list of tool definitions permissible for the given active role.
 * Zero-trust: Unauthenticated requests have role="GUEST" and receive only public tools.
 */
export function getToolsForRole(role: AIRole): AIToolDefinition[] {
  return ALL_TOOLS.filter((t) => t.roles.includes(role));
}

/**
 * Executes a tool by name with strict role authorization and state-mutating audit logging.
 */
export async function executeTool(
  name: string,
  params: any,
  ctx: AIWorkerContext
): Promise<AIToolResult> {
  const tool = TOOL_MAP.get(name);

  if (!tool) {
    return {
      success: false,
      error: `Tool "${name}" does not exist in registry.`,
    };
  }

  // Zero-Trust Role Verification
  if (!tool.roles.includes(ctx.role)) {
    return {
      success: false,
      error: `Forbidden: Role '${ctx.role}' is not authorized to execute tool '${name}'.`,
    };
  }

  try {
    const result = await tool.execute(params, ctx);

    // If mutating tool, create an AuditLog entry
    if (tool.isMutating) {
      try {
        await db.auditLog.create({
          data: {
            userId: ctx.userId || null,
            action: `AI_TOOL_${name.toUpperCase()}`,
            resource: "AI_WORKER",
            details: {
              tool: name,
              role: ctx.role,
              success: result.success,
              params: sanitizeAuditParams(params),
            },
            ipAddress: ctx.ipAddress || null,
            userAgent: ctx.userAgent || null,
          },
        });
      } catch (auditError) {
        console.warn(`[AI Tool Registry] Audit log write failed for ${name}:`, auditError);
      }
    }

    return result;
  } catch (error: any) {
    console.error(`[AI Tool Registry] Tool execution exception for ${name}:`, error);
    return {
      success: false,
      error: error?.message || `Execution of tool "${name}" encountered an internal error.`,
    };
  }
}

function sanitizeAuditParams(params: any): any {
  if (!params || typeof params !== "object") return params;
  const clone = { ...params };
  const sensitiveKeys = ["password", "token", "secret", "apiKey"];
  for (const k of Object.keys(clone)) {
    if (sensitiveKeys.some((s) => k.toLowerCase().includes(s))) {
      clone[k] = "[REDACTED]";
    }
  }
  return clone;
}
