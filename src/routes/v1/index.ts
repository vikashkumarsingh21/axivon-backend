import { analyticsRouter } from "./analytics.routes";
import { managerRouter } from "./manager.routes";
import { contractReviewRouter } from "./contract-review.routes";
import { Router } from "express";
import path from "path";
import fs from "fs";
import { authRouter } from "./auth.routes";
import { publicRouter } from "./public.routes";
import { adminRouter } from "./admin.routes";
import { employeeRouter } from "./employee.routes";
import { clientRouter } from "./client.routes";
import { brokerRouter } from "./broker.routes";
import { teamChatRouter } from "./team-chat.routes";
import { aiRouter, portalAiRouter } from "./ai.routes";
import { cronRouter } from "./cron.routes";
import { adminBlogRouter } from "./admin.blog.routes";
import { publicBlogRouter } from "./public.blog.routes";
import { crmRouter } from "./crm.routes";
import { mobileRouter } from "./mobile.routes";
import { vaultRouter } from "./vault.routes";
import { notificationsRouter } from "./notifications.routes";
import { activityRouter } from "./activity.routes";

import { executiveRouter } from "./executive.routes";
import { automationsRouter } from "./automations.routes";
import { projectLibraryRouter } from "./project-library.routes";
import { portalRouter } from "./portal.routes";
import { accountRouter } from "./account.routes";
import { internRouter, internshipAdminRouter } from "./intern.routes";
import { guardInternWorkspace, requireAuth } from "../../middleware/auth";
import { guardPartnerOnboarding } from "../../lib/partners/onboarding";
export const v1Router = Router();
v1Router.use(guardInternWorkspace);
v1Router.use("/broker", requireAuth, guardPartnerOnboarding);
v1Router.use("/intern", internRouter);
v1Router.use("/admin/internships", internshipAdminRouter);
v1Router.use("/executive", executiveRouter);
v1Router.use("/automations", automationsRouter);
v1Router.use("/project-library", projectLibraryRouter);
v1Router.use(accountRouter);
v1Router.use(portalRouter);

// Master OpenAPI Specification Endpoint
v1Router.get("/openapi.json", (_req, res) => {
  const openapiPath = path.resolve(process.cwd(), "docs/openapi.json");
  if (fs.existsSync(openapiPath)) {
    res.setHeader("Content-Type", "application/json");
    return res.sendFile(openapiPath);
  }
  // Fallback if running from dist/ under local Node.js
  const baseDir =
    typeof __dirname !== "undefined"
      ? __dirname
      : typeof process !== "undefined" && typeof process.cwd === "function"
        ? process.cwd()
        : ".";
  const relativeDocsPath = path.resolve(baseDir, "../../../docs/openapi.json");
  if (typeof fs.existsSync === "function" && fs.existsSync(relativeDocsPath)) {
    res.setHeader("Content-Type", "application/json");
    return res.sendFile(relativeDocsPath);
  }
  return res.status(404).json({ ok: false, error: "OpenAPI specification file not found" });
});

v1Router.use("/auth", authRouter);
v1Router.use("/manager", managerRouter);
v1Router.use("/analytics", analyticsRouter);
v1Router.use("/contract-review", contractReviewRouter);
v1Router.use("/public", publicRouter);
v1Router.use("/public", publicBlogRouter);
v1Router.use("/admin", adminRouter);
v1Router.use("/admin", adminBlogRouter);
v1Router.use("/crm", crmRouter);
v1Router.use("/employee", employeeRouter);
v1Router.use("/client", clientRouter);
v1Router.use("/broker", brokerRouter);
v1Router.use("/team-chat", teamChatRouter);
v1Router.use("/ai", aiRouter);
v1Router.use("/portal-ai", portalAiRouter);
v1Router.use("/cron", cronRouter);
v1Router.use("/mobile", mobileRouter);
v1Router.use("/vault", vaultRouter);
v1Router.use("/notifications", notificationsRouter);
v1Router.use("/activity", activityRouter);

// Convenient root alias for affiliate link redirection (/api/v1/go/:slug)
v1Router.get("/go/:slug", (req, res, next) => {
  req.url = `/go/${req.params.slug}`;
  publicBlogRouter(req, res, next);
});

// Convenient root aliases for Razorpay & Stripe webhooks (/api/v1/webhooks/*)
v1Router.post("/webhooks/razorpay", (req, res, next) => {
  req.url = "/webhooks/razorpay";
  publicRouter(req, res, next);
});

v1Router.post("/webhooks/stripe", (req, res, next) => {
  req.url = "/webhooks/stripe";
  publicRouter(req, res, next);
});

// Convenient root alias for document archive (/api/v1/documents/:id/archive)
v1Router.post("/documents/:id/archive", (req, res, next) => {
  req.url = `/documents/${req.params.id}/archive`;
  adminRouter(req, res, next);
});

export default v1Router;
