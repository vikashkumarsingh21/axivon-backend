export type AIRole =
  | "GUEST"
  | "CLIENT"
  | "EMPLOYEE"
  | "MANAGER"
  | "HR"
  | "ADMIN"
  | "FOUNDER"
  | "CO_FOUNDER";

export interface AIActionCard {
  type:
    | "LEAD_CAPTURED"
    | "ATTENDANCE_MARKED"
    | "WORK_REPORT_SUBMITTED"
    | "TICKET_CREATED"
    | "DOCUMENT_LIST"
    | "PROJECT_LIST"
    | "TASK_LIST"
    | "CERTIFICATE_LIST"
    | "COMPANY_PULSE"
    | "CRM_SEARCH_RESULTS";
  [key: string]: any;
}

export interface AIWorkerContext {
  role: AIRole;
  userId?: string;
  userEmail?: string;
  userName?: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface AIToolResult {
  success: boolean;
  message?: string;
  data?: any;
  actionCard?: AIActionCard;
  error?: string;
}

export interface AIToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: "OBJECT";
    properties: Record<string, any>;
    required?: string[];
  };
  roles: AIRole[];
  isMutating?: boolean;
  execute: (params: any, ctx: AIWorkerContext) => Promise<AIToolResult>;
}

export interface AIWorkerResponse {
  reply: string;
  role: AIRole;
  actionCards: AIActionCard[];
  toolsExecuted: string[];
  engineUsed: "GEMINI" | "LOCAL_FALLBACK";
  conversationId?: string;
}
