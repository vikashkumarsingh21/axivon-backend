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

export const v1Router = Router();

// Master OpenAPI Specification Endpoint
v1Router.get("/openapi.json", (_req, res) => {
  const openapiPath = path.resolve(process.cwd(), "docs/openapi.json");
  if (fs.existsSync(openapiPath)) {
    res.setHeader("Content-Type", "application/json");
    return res.sendFile(openapiPath);
  }
  // Fallback if running from dist/
  const relativeDocsPath = path.resolve(__dirname, "../../../docs/openapi.json");
  if (fs.existsSync(relativeDocsPath)) {
    res.setHeader("Content-Type", "application/json");
    return res.sendFile(relativeDocsPath);
  }
  return res.status(404).json({ ok: false, error: "OpenAPI specification file not found" });
});

v1Router.use("/auth", authRouter);
v1Router.use("/public", publicRouter);
v1Router.use("/public", publicBlogRouter);
v1Router.use("/admin", adminRouter);
v1Router.use("/admin", adminBlogRouter);
v1Router.use("/crm", crmRouter);
v1Router.use("/admin/crm", crmRouter);
v1Router.use("/employee", employeeRouter);
v1Router.use("/client", clientRouter);
v1Router.use("/broker", brokerRouter);
v1Router.use("/team-chat", teamChatRouter);
v1Router.use("/ai", aiRouter);
v1Router.use("/portal-ai", portalAiRouter);
v1Router.use("/cron", cronRouter);
v1Router.use("/mobile", mobileRouter);

// Convenient root alias for affiliate link redirection (/api/v1/go/:slug)
v1Router.get("/go/:slug", (req, res, next) => {
  req.url = `/go/${req.params.slug}`;
  publicBlogRouter(req, res, next);
});

// Convenient alias for document archive (/api/v1/documents/:id/archive)
v1Router.post("/documents/:id/archive", (req, res, next) => {
  req.url = `/documents/${req.params.id}/archive`;
  adminRouter(req, res, next);
});

export default v1Router;
