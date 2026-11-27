const fs = require("fs");
const path = require("path");

const baseDir = path.resolve(__dirname, "../src/routes/v1");
const files = fs.readdirSync(baseDir).filter((f) => f.endsWith(".ts"));

const routePrefixes = {
  "auth.routes.ts": "/api/v1/auth",
  "mobile.routes.ts": "/api/v1/mobile",
  "public.routes.ts": "/api/v1/public",
  "public.blog.routes.ts": "/api/v1/public",
  "admin.routes.ts": "/api/v1/admin",
  "admin.blog.routes.ts": "/api/v1/admin",
  "crm.routes.ts": "/api/v1/crm",
  "employee.routes.ts": "/api/v1/employee",
  "client.routes.ts": "/api/v1/client",
  "broker.routes.ts": "/api/v1/broker",
  "team-chat.routes.ts": "/api/v1/team-chat",
  "ai.routes.ts": "/api/v1/ai",
  "cron.routes.ts": "/api/v1/cron",
  "index.ts": "/api/v1",
};

const allEndpoints = [];

for (const file of files) {
  const filePath = path.join(baseDir, file);
  const content = fs.readFileSync(filePath, "utf8");
  const prefix = routePrefixes[file] || "/api/v1";

  // Regex for express router method calls
  const regex = /(?:router|authRouter|mobileRouter|publicRouter|adminRouter|employeeRouter|clientRouter|brokerRouter|teamChatRouter|aiRouter|portalAiRouter|cronRouter|adminBlogRouter|publicBlogRouter|crmRouter|v1Router)\.(get|post|put|patch|delete)\s*\(\s*(\[[^\]]+\]|"[^"]+"|\'[^\']+\'|`[^`]+`)/gi;

  let match;
  while ((match = regex.exec(content)) !== null) {
    const method = match[1].toUpperCase();
    let rawPath = match[2].trim();

    const paths = [];
    if (rawPath.startsWith("[") && rawPath.endsWith("]")) {
      const items = rawPath.slice(1, -1).split(",");
      for (const item of items) {
        paths.push(item.trim().replace(/^["'`]|["'`]$/g, ""));
      }
    } else {
      paths.push(rawPath.replace(/^["'`]|["'`]$/g, ""));
    }

    for (const p of paths) {
      let fullPath;
      if (file === "ai.routes.ts" && match[0].includes("portalAiRouter")) {
        fullPath = `/api/v1/portal-ai${p === "/" ? "" : p}`;
      } else {
        fullPath = `${prefix}${p === "/" ? "" : p}`;
      }
      allEndpoints.push({
        file,
        method,
        subPath: p,
        fullPath,
      });
    }
  }
}

// Add system probes from app.ts
allEndpoints.push({ file: "app.ts", method: "GET", subPath: "/health", fullPath: "/health" });
allEndpoints.push({ file: "app.ts", method: "GET", subPath: "/", fullPath: "/" });

console.log(`Total endpoints audited: ${allEndpoints.length}`);
const counts = {};
for (const ep of allEndpoints) {
  counts[ep.file] = (counts[ep.file] || 0) + 1;
}
console.log(JSON.stringify(counts, null, 2));

fs.writeFileSync(
  path.resolve(__dirname, "audited-endpoints.json"),
  JSON.stringify(allEndpoints, null, 2)
);
