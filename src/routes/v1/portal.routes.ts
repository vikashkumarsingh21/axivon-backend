import { GET as listPrivacyRequests } from "./portal/admin/legal/privacy-requests";
import * as AdminBrokersId from "./portal/admin/brokers/by-id";
import * as AdminBrokersBulkAction from "./portal/admin/brokers/bulk-action";
import * as AdminSupportBrokersTicketid from "./portal/admin/support/brokers/by-ticket";
import * as AdminAiKnowledge from "./portal/admin/ai/knowledge";
import * as AdminAiKnowledgeFeedback from "./portal/admin/ai/knowledge/feedback";
import * as AdminAiKnowledgeGaps from "./portal/admin/ai/knowledge/gaps";
import * as AdminAiKnowledgeSeed from "./portal/admin/ai/knowledge/seed";
import * as AdminAiKnowledgeSettings from "./portal/admin/ai/knowledge/settings";
import * as AdminAiKnowledgeUpload from "./portal/admin/ai/knowledge/upload";
import * as AdminAppSettings from "./portal/admin/app/settings";
import * as AdminAttendancePolicies from "./portal/admin/attendance/policies";
import * as AdminAttendanceRegularize from "./portal/admin/attendance/regularize";
import * as AdminBrokers from "./portal/admin/brokers";
import * as AdminCommissionRules from "./portal/admin/commission-rules";
import * as AdminCommissions from "./portal/admin/commissions";
import * as AdminContentIndustries from "./portal/admin/content/industries";
import * as AdminEmailSettings from "./portal/admin/email/settings";
import * as AdminEmailTest from "./portal/admin/email/test";
import * as AdminExportHistory from "./portal/admin/export/history";
import * as AdminExportPartners from "./portal/admin/export/partners";
import * as AdminExportPartnersPreview from "./portal/admin/export/partners/preview";
import * as AdminLegalPolicies from "./portal/admin/legal/policies";
import * as AdminLoginPosters from "./portal/admin/login-posters";
import * as AdminLoginPostersUpload from "./portal/admin/login-posters/upload";
import * as AdminPartnerContracts from "./portal/admin/partner-contracts";
import * as AdminPartnerDocuments from "./portal/admin/partner-documents";
import * as AdminPartnerPayments from "./portal/admin/partner-payments";
import * as AdminPaymentSettings from "./portal/admin/payment-settings";
import * as AdminPrivilegedAccounts from "./portal/admin/privileged-accounts";
import * as AdminPrivilegedAccountsInitiateEmailChange from "./portal/admin/privileged-accounts/initiate-email-change";
import * as AdminPrivilegedAccountsInitiatePasswordReset from "./portal/admin/privileged-accounts/initiate-password-reset";
import * as AdminSupportBrokers from "./portal/admin/support/brokers";
import * as AppVersion from "./portal/app/version";
import * as BrokerContracts from "./portal/broker/contracts";
import * as BrokerDrafts from "./portal/broker/drafts";
import * as BrokerLeadsUpload from "./portal/broker/leads/upload";
import * as AdminAiKnowledgeId from "./portal/admin/ai/knowledge/by-id";
import * as AdminAiKnowledgeGapsId from "./portal/admin/ai/knowledge/gaps/by-id";
import * as AdminBrokersIdDeactivate from "./portal/admin/brokers/by-id/deactivate";
import * as AdminBrokersIdDependencyCheck from "./portal/admin/brokers/by-id/dependency-check";
import * as AdminBrokersIdNotes from "./portal/admin/brokers/by-id/notes";
import * as AdminCommissionRulesId from "./portal/admin/commission-rules/by-id";
import * as AdminCommissionsId from "./portal/admin/commissions/by-id";
import * as AdminContentIndustriesId from "./portal/admin/content/industries/by-id";
import * as AdminLegalPoliciesId from "./portal/admin/legal/policies/by-id";
import * as AdminLegalPrivacyRequestsId from "./portal/admin/legal/privacy-requests/by-id";
import * as AdminLoginPostersId from "./portal/admin/login-posters/by-id";
import * as AdminPartnerContractsId from "./portal/admin/partner-contracts/by-id";
import * as AdminPartnerDocumentsId from "./portal/admin/partner-documents/by-id";
import * as AdminPartnerPaymentsId from "./portal/admin/partner-payments/by-id";
import * as AdminPartnerProjectsId from "./portal/admin/partner-projects/by-id";
import * as AdminPartnerProjectsIdCompletion from "./portal/admin/partner-projects/by-id/completion";
import * as AdminPartnerProjectsIdDelivery from "./portal/admin/partner-projects/by-id/delivery";
import * as AdminPartnerProjectsIdPricing from "./portal/admin/partner-projects/by-id/pricing";
import * as AdminPartnerProjectsIdReport from "./portal/admin/partner-projects/by-id/report";
import * as AdminPartnerProjectsIdResendClientActivation from "./portal/admin/partner-projects/by-id/resend-client-activation";
import * as AdminPartnerProjectsIdTechnicalReview from "./portal/admin/partner-projects/by-id/technical-review";
import * as AdminPrivilegedAccountsIdAudit from "./portal/admin/privileged-accounts/by-id/audit";
import * as AdminPrivilegedAccountsIdStatus from "./portal/admin/privileged-accounts/by-id/status";
import * as BrokerContractsIdDownload from "./portal/broker/contracts/by-id/download";
import * as BrokerContractsIdUpload from "./portal/broker/contracts/by-id/upload";
import * as BrokerPaymentsIdSubmit from "./portal/broker/payments/by-id/submit";
import { Router } from "express";
import {
  requireAuth,
  requireRole,
  blockCompletedInternWrites,
} from "../../middleware/auth";
import { portalHandler } from "../../lib/http/portal-handler";
export const portalRouter = Router();
const adminAccess = [
  requireAuth,
  requireRole("ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"),
  blockCompletedInternWrites,
];
portalRouter.get(
  "/admin/ai/knowledge",
  adminAccess,
  portalHandler(AdminAiKnowledge.GET),
);
portalRouter.post(
  "/admin/ai/knowledge",
  adminAccess,
  portalHandler(AdminAiKnowledge.POST),
);
portalRouter.get(
  "/admin/ai/knowledge/feedback",
  adminAccess,
  portalHandler(AdminAiKnowledgeFeedback.GET),
);
portalRouter.get(
  "/admin/ai/knowledge/gaps",
  adminAccess,
  portalHandler(AdminAiKnowledgeGaps.GET),
);
portalRouter.post(
  "/admin/ai/knowledge/seed",
  adminAccess,
  portalHandler(AdminAiKnowledgeSeed.POST),
);
portalRouter.get(
  "/admin/ai/knowledge/settings",
  adminAccess,
  portalHandler(AdminAiKnowledgeSettings.GET),
);
portalRouter.put(
  "/admin/ai/knowledge/settings",
  adminAccess,
  portalHandler(AdminAiKnowledgeSettings.PUT),
);
portalRouter.post(
  "/admin/ai/knowledge/upload",
  adminAccess,
  portalHandler(AdminAiKnowledgeUpload.POST),
);
portalRouter.get(
  "/admin/app/settings",
  adminAccess,
  portalHandler(AdminAppSettings.GET),
);
portalRouter.patch(
  "/admin/app/settings",
  adminAccess,
  portalHandler(AdminAppSettings.PATCH),
);
portalRouter.get(
  "/admin/attendance/policies",
  adminAccess,
  portalHandler(AdminAttendancePolicies.GET),
);
portalRouter.patch(
  "/admin/attendance/policies",
  adminAccess,
  portalHandler(AdminAttendancePolicies.PATCH),
);
portalRouter.get(
  "/admin/attendance/regularize",
  adminAccess,
  portalHandler(AdminAttendanceRegularize.GET),
);
portalRouter.post(
  "/admin/attendance/regularize",
  adminAccess,
  portalHandler(AdminAttendanceRegularize.POST),
);
portalRouter.get(
  "/admin/brokers",
  adminAccess,
  portalHandler(AdminBrokers.GET),
);
portalRouter.post(
  "/admin/brokers",
  adminAccess,
  portalHandler(AdminBrokers.POST),
);
portalRouter.get(
  "/admin/commission-rules",
  adminAccess,
  portalHandler(AdminCommissionRules.GET),
);
portalRouter.post(
  "/admin/commission-rules",
  adminAccess,
  portalHandler(AdminCommissionRules.POST),
);
portalRouter.get(
  "/admin/commissions",
  adminAccess,
  portalHandler(AdminCommissions.GET),
);
portalRouter.get(
  "/admin/content/industries",
  adminAccess,
  portalHandler(AdminContentIndustries.GET),
);
portalRouter.post(
  "/admin/content/industries",
  adminAccess,
  portalHandler(AdminContentIndustries.POST),
);
portalRouter.get(
  "/admin/email/settings",
  adminAccess,
  portalHandler(AdminEmailSettings.GET),
);
portalRouter.post(
  "/admin/email/test",
  adminAccess,
  portalHandler(AdminEmailTest.POST),
);
portalRouter.get(
  "/admin/export/history",
  adminAccess,
  portalHandler(AdminExportHistory.GET),
);
portalRouter.post(
  "/admin/export/partners",
  adminAccess,
  portalHandler(AdminExportPartners.POST),
);
portalRouter.post(
  "/admin/export/partners/preview",
  adminAccess,
  portalHandler(AdminExportPartnersPreview.POST),
);
portalRouter.get(
  "/admin/legal/policies",
  adminAccess,
  portalHandler(AdminLegalPolicies.GET),
);
portalRouter.post(
  "/admin/legal/policies",
  adminAccess,
  portalHandler(AdminLegalPolicies.POST),
);
portalRouter.get(
  "/admin/login-posters",
  adminAccess,
  portalHandler(AdminLoginPosters.GET),
);
portalRouter.post(
  "/admin/login-posters",
  adminAccess,
  portalHandler(AdminLoginPosters.POST),
);
portalRouter.post(
  "/admin/login-posters/upload",
  adminAccess,
  portalHandler(AdminLoginPostersUpload.POST),
);
portalRouter.get(
  "/admin/partner-contracts",
  adminAccess,
  portalHandler(AdminPartnerContracts.GET),
);
portalRouter.post(
  "/admin/partner-contracts",
  adminAccess,
  portalHandler(AdminPartnerContracts.POST),
);
portalRouter.get(
  "/admin/partner-documents",
  adminAccess,
  portalHandler(AdminPartnerDocuments.GET),
);
portalRouter.post(
  "/admin/partner-documents",
  adminAccess,
  portalHandler(AdminPartnerDocuments.POST),
);
portalRouter.get(
  "/admin/partner-payments",
  adminAccess,
  portalHandler(AdminPartnerPayments.GET),
);
portalRouter.get(
  "/admin/payment-settings",
  adminAccess,
  portalHandler(AdminPaymentSettings.GET),
);
portalRouter.post(
  "/admin/payment-settings",
  adminAccess,
  portalHandler(AdminPaymentSettings.POST),
);
portalRouter.get(
  "/admin/privileged-accounts",
  adminAccess,
  portalHandler(AdminPrivilegedAccounts.GET),
);
portalRouter.post(
  "/admin/privileged-accounts/initiate-email-change",
  adminAccess,
  portalHandler(AdminPrivilegedAccountsInitiateEmailChange.POST),
);
portalRouter.post(
  "/admin/privileged-accounts/initiate-password-reset",
  adminAccess,
  portalHandler(AdminPrivilegedAccountsInitiatePasswordReset.POST),
);
portalRouter.get(
  "/admin/support/brokers",
  adminAccess,
  portalHandler(AdminSupportBrokers.GET),
);
portalRouter.get("/app/version", portalHandler(AppVersion.GET));
portalRouter.get(
  "/broker/contracts",
  requireAuth,
  blockCompletedInternWrites,
  portalHandler(BrokerContracts.GET),
);
portalRouter.get(
  "/broker/drafts",
  requireAuth,
  blockCompletedInternWrites,
  portalHandler(BrokerDrafts.GET),
);
portalRouter.post(
  "/broker/drafts",
  requireAuth,
  blockCompletedInternWrites,
  portalHandler(BrokerDrafts.POST),
);
portalRouter.delete(
  "/broker/drafts",
  requireAuth,
  blockCompletedInternWrites,
  portalHandler(BrokerDrafts.DELETE),
);
portalRouter.post(
  "/broker/leads/upload",
  requireAuth,
  blockCompletedInternWrites,
  portalHandler(BrokerLeadsUpload.POST),
);
portalRouter.get(
  "/admin/ai/knowledge/:id",
  adminAccess,
  portalHandler(AdminAiKnowledgeId.GET),
);
portalRouter.patch(
  "/admin/ai/knowledge/:id",
  adminAccess,
  portalHandler(AdminAiKnowledgeId.PATCH),
);
portalRouter.delete(
  "/admin/ai/knowledge/:id",
  adminAccess,
  portalHandler(AdminAiKnowledgeId.DELETE),
);
portalRouter.patch(
  "/admin/ai/knowledge/gaps/:id",
  adminAccess,
  portalHandler(AdminAiKnowledgeGapsId.PATCH),
);
portalRouter.post(
  "/admin/brokers/:id/deactivate",
  adminAccess,
  portalHandler(AdminBrokersIdDeactivate.POST),
);
portalRouter.get(
  "/admin/brokers/:id/dependency-check",
  adminAccess,
  portalHandler(AdminBrokersIdDependencyCheck.GET),
);
portalRouter.get(
  "/admin/brokers/:id/notes",
  adminAccess,
  portalHandler(AdminBrokersIdNotes.GET),
);
portalRouter.post(
  "/admin/brokers/:id/notes",
  adminAccess,
  portalHandler(AdminBrokersIdNotes.POST),
);
portalRouter.patch(
  "/admin/commission-rules/:id",
  adminAccess,
  portalHandler(AdminCommissionRulesId.PATCH),
);
portalRouter.patch(
  "/admin/commissions/:id",
  adminAccess,
  portalHandler(AdminCommissionsId.PATCH),
);
portalRouter.get(
  "/admin/content/industries/:id",
  adminAccess,
  portalHandler(AdminContentIndustriesId.GET),
);
portalRouter.patch(
  "/admin/content/industries/:id",
  adminAccess,
  portalHandler(AdminContentIndustriesId.PATCH),
);
portalRouter.delete(
  "/admin/content/industries/:id",
  adminAccess,
  portalHandler(AdminContentIndustriesId.DELETE),
);
portalRouter.get(
  "/admin/legal/policies/:id",
  adminAccess,
  portalHandler(AdminLegalPoliciesId.GET),
);
portalRouter.patch(
  "/admin/legal/policies/:id",
  adminAccess,
  portalHandler(AdminLegalPoliciesId.PATCH),
);
portalRouter.delete(
  "/admin/legal/policies/:id",
  adminAccess,
  portalHandler(AdminLegalPoliciesId.DELETE),
);
portalRouter.get(
  "/admin/legal/privacy-requests/:id",
  adminAccess,
  portalHandler(AdminLegalPrivacyRequestsId.GET),
);
portalRouter.patch(
  "/admin/legal/privacy-requests/:id",
  adminAccess,
  portalHandler(AdminLegalPrivacyRequestsId.PATCH),
);
portalRouter.get(
  "/admin/login-posters/:id",
  adminAccess,
  portalHandler(AdminLoginPostersId.GET),
);
portalRouter.patch(
  "/admin/login-posters/:id",
  adminAccess,
  portalHandler(AdminLoginPostersId.PATCH),
);
portalRouter.delete(
  "/admin/login-posters/:id",
  adminAccess,
  portalHandler(AdminLoginPostersId.DELETE),
);
portalRouter.get(
  "/admin/partner-contracts/:id",
  adminAccess,
  portalHandler(AdminPartnerContractsId.GET),
);
portalRouter.patch(
  "/admin/partner-contracts/:id",
  adminAccess,
  portalHandler(AdminPartnerContractsId.PATCH),
);
portalRouter.get(
  "/admin/partner-documents/:id",
  adminAccess,
  portalHandler(AdminPartnerDocumentsId.GET),
);
portalRouter.patch(
  "/admin/partner-documents/:id",
  adminAccess,
  portalHandler(AdminPartnerDocumentsId.PATCH),
);
portalRouter.delete(
  "/admin/partner-documents/:id",
  adminAccess,
  portalHandler(AdminPartnerDocumentsId.DELETE),
);
portalRouter.get(
  "/admin/partner-payments/:id",
  adminAccess,
  portalHandler(AdminPartnerPaymentsId.GET),
);
portalRouter.patch(
  "/admin/partner-payments/:id",
  adminAccess,
  portalHandler(AdminPartnerPaymentsId.PATCH),
);
portalRouter.get(
  "/admin/partner-projects/:id",
  adminAccess,
  portalHandler(AdminPartnerProjectsId.GET),
);
portalRouter.patch(
  "/admin/partner-projects/:id",
  adminAccess,
  portalHandler(AdminPartnerProjectsId.PATCH),
);
portalRouter.post(
  "/admin/partner-projects/:id/completion",
  adminAccess,
  portalHandler(AdminPartnerProjectsIdCompletion.POST),
);
portalRouter.post(
  "/admin/partner-projects/:id/delivery",
  adminAccess,
  portalHandler(AdminPartnerProjectsIdDelivery.POST),
);
portalRouter.post(
  "/admin/partner-projects/:id/pricing",
  adminAccess,
  portalHandler(AdminPartnerProjectsIdPricing.POST),
);
portalRouter.post(
  "/admin/partner-projects/:id/report",
  adminAccess,
  portalHandler(AdminPartnerProjectsIdReport.POST),
);
portalRouter.get(
  "/admin/partner-projects/:id/report",
  adminAccess,
  portalHandler(AdminPartnerProjectsIdReport.GET),
);
portalRouter.post(
  "/admin/partner-projects/:id/resend-client-activation",
  adminAccess,
  portalHandler(AdminPartnerProjectsIdResendClientActivation.POST),
);
portalRouter.post(
  "/admin/partner-projects/:id/technical-review",
  adminAccess,
  portalHandler(AdminPartnerProjectsIdTechnicalReview.POST),
);
portalRouter.get(
  "/admin/privileged-accounts/:id/audit",
  adminAccess,
  portalHandler(AdminPrivilegedAccountsIdAudit.GET),
);
portalRouter.patch(
  "/admin/privileged-accounts/:id/status",
  adminAccess,
  portalHandler(AdminPrivilegedAccountsIdStatus.PATCH),
);
portalRouter.get(
  "/broker/contracts/:id/download",
  requireAuth,
  blockCompletedInternWrites,
  portalHandler(BrokerContractsIdDownload.GET),
);
portalRouter.post(
  "/broker/contracts/:id/download",
  requireAuth,
  blockCompletedInternWrites,
  portalHandler(BrokerContractsIdDownload.POST),
);
portalRouter.post(
  "/broker/contracts/:id/upload",
  requireAuth,
  blockCompletedInternWrites,
  portalHandler(BrokerContractsIdUpload.POST),
);
portalRouter.post(
  "/broker/payments/:id/submit",
  requireAuth,
  blockCompletedInternWrites,
  portalHandler(BrokerPaymentsIdSubmit.POST),
);
portalRouter.get(
  "/admin/support/brokers/:ticketId",
  adminAccess,
  portalHandler(AdminSupportBrokersTicketid.GET),
);
portalRouter.post(
  "/admin/support/brokers/:ticketId",
  adminAccess,
  portalHandler(AdminSupportBrokersTicketid.POST),
);
portalRouter.post(
  "/admin/brokers/bulk-action",
  adminAccess,
  portalHandler(AdminBrokersBulkAction.POST),
);
portalRouter.patch(
  "/admin/brokers/:id",
  adminAccess,
  portalHandler(AdminBrokersId.PATCH),
);
portalRouter.delete(
  "/admin/brokers/:id",
  adminAccess,
  portalHandler(AdminBrokersId.DELETE),
);

portalRouter.get(
  "/admin/legal/privacy-requests",
  adminAccess,
  portalHandler(listPrivacyRequests),
);
