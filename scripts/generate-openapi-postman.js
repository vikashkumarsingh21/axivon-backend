const fs = require("fs");
const path = require("path");

const audited = require("./audited-endpoints.json");
const docsDir = path.resolve(__dirname, "../docs");

if (!fs.existsSync(docsDir)) {
  fs.mkdirSync(docsDir, { recursive: true });
}

// Map files to Modules & Roles
function getModuleInfo(file, fullPath) {
  if (fullPath.startsWith("/api/v1/auth")) {
    return { tag: "Auth", role: fullPath.includes("/login") || fullPath.includes("/forgot") || fullPath.includes("/reset") || fullPath.includes("/refresh") ? "GUEST" : "AUTHENTICATED" };
  }
  if (fullPath.startsWith("/api/v1/mobile")) {
    return { tag: "Mobile", role: fullPath.includes("/config") ? "GUEST" : "AUTHENTICATED" };
  }
  if (fullPath.startsWith("/api/v1/public") || fullPath.startsWith("/api/v1/go") || fullPath === "/health" || fullPath === "/") {
    return { tag: "Public", role: "GUEST" };
  }
  if (fullPath.startsWith("/api/v1/admin/crm") || fullPath.startsWith("/api/v1/crm")) {
    return { tag: "CRM", role: "ADMIN" };
  }
  if (fullPath.startsWith("/api/v1/admin")) {
    return { tag: "Admin", role: "ADMIN" };
  }
  if (fullPath.startsWith("/api/v1/employee")) {
    return { tag: "Employee", role: "EMPLOYEE" };
  }
  if (fullPath.startsWith("/api/v1/client")) {
    return { tag: "Client", role: fullPath.includes("/auth/activate") ? "GUEST" : "CLIENT" };
  }
  if (fullPath.startsWith("/api/v1/broker")) {
    return { tag: "Partner", role: "BROKER" };
  }
  if (fullPath.startsWith("/api/v1/team-chat")) {
    return { tag: "Team Chat", role: "EMPLOYEE" };
  }
  if (fullPath.startsWith("/api/v1/ai") || fullPath.startsWith("/api/v1/portal-ai")) {
    return { tag: "AI", role: fullPath.startsWith("/api/v1/portal-ai") ? "AUTHENTICATED" : "GUEST" };
  }
  if (fullPath.startsWith("/api/v1/cron")) {
    return { tag: "Cron", role: "GUEST" };
  }
  return { tag: "System", role: "GUEST" };
}

// Convert express route param :param to OpenAPI {param}
function toOpenApiPath(p) {
  return p.replace(/:([a-zA-Z0-9_]+)/g, "{$1}");
}

// Common Standard Error Schemas
const standardErrorSchema = {
  type: "object",
  properties: {
    ok: { type: "boolean", example: false },
    success: { type: "boolean", example: false },
    code: { type: "string", example: "VALIDATION_ERROR" },
    message: { type: "string", example: "Human readable error description." },
    error: { type: "string", example: "Human readable error description." },
    errors: {
      type: "array",
      items: {
        type: "object",
        properties: {
          field: { type: "string", example: "email" },
          message: { type: "string", example: "Invalid email address" },
        },
      },
    },
  },
};

const openapi = {
  openapi: "3.0.3",
  info: {
    title: "Axivon Technologies API — Enterprise & Native Mobile Contract",
    version: "1.0.0",
    description:
      "Production REST API specification for Axivon Technologies web platforms and Android Kotlin native application. Supports dual authentication via JWT Bearer tokens and HttpOnly Session cookies.",
    contact: {
      name: "Axivon Engineering Team",
      email: "support@axivontech.in",
      url: "https://axivontech.in",
    },
  },
  servers: [
    {
      url: "https://api.axivontech.in",
      description: "Production Cloud Cluster (Render / Vercel)",
    },
    {
      url: "http://localhost:5000",
      description: "Local Development Node.js Server",
    },
  ],
  tags: [
    { name: "Auth", description: "Identity, session tokens, mobile JWT refresh, and password recovery" },
    { name: "Mobile", description: "Native Kotlin mobile configuration, startup bootstrap, and FCM device tokens" },
    { name: "Public", description: "Public landing inquiries, blog articles, services catalog, and dynamic sitemaps" },
    { name: "Admin", description: "Executive portal, attendance tracking, HR management, and platform governance" },
    { name: "CRM", description: "Sales pipeline, lead management, proposals, deals, and commission approval" },
    { name: "Employee", description: "Self-service staff portal, attendance check-in/out, daily work reports, and tasks" },
    { name: "Client", description: "Client deliverables, milestone verification, UAT approval, and GST tax invoices" },
    { name: "Partner", description: "Business partner referral engine, commission ledger in INR, and payout requests" },
    { name: "Team Chat", description: "Internal company conversations, direct messaging, and group channels" },
    { name: "AI", description: "Intelligent chatbot assistant, lead capture AI, and employee portal AI copilot" },
    { name: "Cron", description: "Automated midnight attendance closure and scheduled reminder triggers" },
  ],
  components: {
    securitySchemes: {
      BearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Standard JWT Bearer token issued during login/refresh for Kotlin Android & external clients.",
      },
      CookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "axivon_session",
        description: "HttpOnly SameSite session cookie for Next.js web application browsers.",
      },
    },
    schemas: {
      StandardError: standardErrorSchema,
      MobileConfig: {
        type: "object",
        properties: {
          minAndroidVersion: { type: "string", example: "1.0.0" },
          minAndroidBuildCode: { type: "integer", example: 10 },
          latestAndroidVersion: { type: "string", example: "1.0.4" },
          latestAndroidBuildCode: { type: "integer", example: 14 },
          forceUpdate: { type: "boolean", example: false },
          maintenanceMode: { type: "boolean", example: false },
          maintenanceMessage: { type: "string", example: "Scheduled maintenance in progress." },
          playStoreUrl: { type: "string", example: "https://play.google.com/store/apps/details?id=com.axivon.app" },
          supportEmail: { type: "string", example: "support@axivontech.in" },
        },
      },
      MobileBootstrap: {
        type: "object",
        properties: {
          profile: {
            type: "object",
            properties: {
              id: { type: "string", example: "usr_12345" },
              name: { type: "string", example: "Alex Mercer" },
              email: { type: "string", example: "alex@axivontech.in" },
              role: { type: "string", example: "EMPLOYEE" },
            },
          },
          role: { type: "string", example: "EMPLOYEE" },
          permissions: { type: "array", items: { type: "string" }, example: ["tasks:read", "tasks:write"] },
          unreadNotificationsCount: { type: "integer", example: 3 },
          unreadChatCount: { type: "integer", example: 0 },
          todayAttendanceStatus: {
            type: "object",
            nullable: true,
            properties: {
              hasPunchedIn: { type: "boolean", example: true },
              hasPunchedOut: { type: "boolean", example: false },
              punchInTime: { type: "string", format: "date-time" },
              punchOutTime: { type: "string", format: "date-time", nullable: true },
              totalMinutesWorked: { type: "integer", example: 240 },
              status: { type: "string", example: "PRESENT" },
            },
          },
        },
      },
    },
  },
  paths: {},
};

// Postman collection root
const postman = {
  info: {
    name: "Axivon Technologies API — Master Collection",
    _postman_id: "axivon-master-api-collection",
    description: "Complete API collection for Axivon Technologies web and native mobile backend.",
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
  },
  variable: [
    { key: "BASE_URL", value: "https://api.axivontech.in", type: "string" },
    { key: "ACCESS_TOKEN", value: "", type: "string" },
    { key: "REFRESH_TOKEN", value: "", type: "string" },
  ],
  auth: {
    type: "bearer",
    bearer: [
      { key: "token", value: "{{ACCESS_TOKEN}}", type: "string" },
    ],
  },
  item: [],
};

// Folders map for Postman
const folderMap = new Map();

for (const ep of audited) {
  const { tag, role } = getModuleInfo(ep.file, ep.fullPath);
  const openPath = toOpenApiPath(ep.fullPath);

  if (!openapi.paths[openPath]) {
    openapi.paths[openPath] = {};
  }

  const methodLower = ep.method.toLowerCase();

  // Extract path parameters
  const pathParams = [];
  const paramMatches = ep.fullPath.match(/:([a-zA-Z0-9_]+)/g);
  if (paramMatches) {
    for (const pm of paramMatches) {
      const name = pm.slice(1);
      pathParams.push({
        name,
        in: "path",
        required: true,
        schema: { type: "string" },
        description: `Identifier for ${name}`,
      });
    }
  }

  // Add query parameters for lists
  const queryParams = [];
  if (ep.method === "GET" && (ep.subPath.includes("list") || ep.subPath === "" || ep.subPath === "/" || !ep.subPath.includes(":"))) {
    if (ep.subPath !== "/health" && ep.subPath !== "/config" && ep.subPath !== "/bootstrap" && ep.subPath !== "/session") {
      queryParams.push(
        { name: "page", in: "query", schema: { type: "integer", default: 1 }, description: "Page number" },
        { name: "limit", in: "query", schema: { type: "integer", default: 20 }, description: "Items per page" },
        { name: "search", in: "query", schema: { type: "string" }, description: "Fuzzy search query" }
      );
    }
  }

  // Generate Request Body Example
  let requestBody = undefined;
  let postmanBody = undefined;

  if (["POST", "PUT", "PATCH"].includes(ep.method)) {
    let exampleBody = {};
    if (ep.fullPath.includes("/login")) {
      exampleBody = { email: "admin@axivontech.in", password: "YourSecurePassword123!", clientType: "mobile" };
    } else if (ep.fullPath.includes("/refresh")) {
      exampleBody = { refreshToken: "art_sample_refresh_token_string" };
    } else if (ep.fullPath.includes("/uploads/presign")) {
      exampleBody = { fileName: "avatar.jpg", contentType: "image/jpeg", folder: "avatars" };
    } else if (ep.fullPath.includes("/sessions/revoke-all")) {
      exampleBody = {};
    } else if (ep.fullPath.includes("/notifications/read-all")) {
      exampleBody = {};
    } else if (ep.fullPath.includes("/device-token")) {
      exampleBody = { token: "fcm_device_sample_registration_token_12345", platform: "ANDROID", deviceName: "Google Pixel 8", appVersion: "1.0.4" };
    } else if (ep.fullPath.includes("/logout-device")) {
      exampleBody = { refreshToken: "art_sample_refresh_token_string", deviceToken: "fcm_token_optional" };
    } else if (ep.fullPath.includes("/attendance") && ep.method === "POST") {
      exampleBody = { action: "check-in", breakType: "LUNCH", notes: "Shift started", latitude: 19.076, longitude: 72.8777, deviceInfo: "Android 14 - Pixel 8" };
    } else if (ep.fullPath.includes("/punch-in")) {
      exampleBody = { latitude: 19.076, longitude: 72.8777, locationAddress: "Mumbai Headquarters", notes: "Shift start" };
    } else if (ep.fullPath.includes("/punch-out")) {
      exampleBody = { latitude: 19.076, longitude: 72.8777, notes: "End of daily engineering shift" };
    } else if (ep.fullPath.includes("/leads")) {
      exampleBody = { name: "John Doe", email: "john@acme.com", phone: "+919876543210", companyName: "Acme Corp", serviceInterest: "Custom Software Development", budget: "₹5,00,000" };
    } else if (ep.fullPath.includes("/chat")) {
      exampleBody = { message: "Hello Axivon Support", conversationId: "conv_sample_id" };
    } else {
      exampleBody = { notes: "Sample transaction payload" };
    }

    requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            example: exampleBody,
          },
        },
      },
    };

    postmanBody = {
      mode: "raw",
      raw: JSON.stringify(exampleBody, null, 2),
      options: { raw: { language: "json" } },
    };
  }

  const isPublic = role === "GUEST";
  const security = isPublic ? [] : [{ BearerAuth: [] }, { CookieAuth: [] }];

  const operation = {
    tags: [tag],
    summary: `${ep.method} ${ep.fullPath}`,
    description: `Endpoint mounted from \`${ep.file}\`.\n\n**Authorized Roles:** \`${role}\``,
    operationId: `${ep.method.toLowerCase()}_${ep.fullPath.replace(/[^a-zA-Z0-9]/g, "_")}`,
    parameters: [...pathParams, ...queryParams],
    responses: {
      "200": {
        description: "Operation executed successfully",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                success: { type: "boolean", example: true },
                ok: { type: "boolean", example: true },
                data: { type: "object" },
                message: { type: "string", example: "Request completed successfully." },
              },
            },
          },
        },
      },
      "400": {
        description: "Validation or payload error",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/StandardError" },
          },
        },
      },
      "401": {
        description: "Authentication token missing or invalid",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/StandardError" },
          },
        },
      },
      "403": {
        description: "Access forbidden — insufficient role permissions",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/StandardError" },
          },
        },
      },
      "404": {
        description: "Requested resource was not found",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/StandardError" },
          },
        },
      },
      "429": {
        description: "Rate limit exceeded — too many requests",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                ok: { type: "boolean", example: false },
                code: { type: "string", example: "RATE_LIMITED" },
                message: { type: "string", example: "Too many requests from this IP, please try again in 15 minutes." },
              },
            },
          },
        },
      },
    },
  };

  if (requestBody) {
    operation.requestBody = requestBody;
  }
  if (!isPublic) {
    operation.security = security;
  }

  openapi.paths[openPath][methodLower] = operation;

  // Add to Postman item structure
  if (!folderMap.has(tag)) {
    folderMap.set(tag, {
      name: tag,
      item: [],
      description: `Collection for ${tag} module endpoints`,
    });
  }

  const folder = folderMap.get(tag);
  const postmanUrlPath = ep.fullPath.replace(/^\//, "").split("/").map((part) => (part.startsWith(":") ? `{{${part.slice(1)}}}` : part));

  folder.item.push({
    name: `${ep.method} ${ep.fullPath}`,
    request: {
      method: ep.method,
      header: [
        { key: "Content-Type", value: "application/json" },
        { key: "X-Client-Type", value: "mobile" },
      ],
      url: {
        raw: `{{BASE_URL}}${ep.fullPath}`,
        host: ["{{BASE_URL}}"],
        path: postmanUrlPath,
      },
      body: postmanBody,
      description: `Role required: ${role}\nMount file: ${ep.file}`,
    },
  });
}

// Assemble Postman items
for (const folder of folderMap.values()) {
  postman.item.push(folder);
}

// Write files
const openapiPath = path.resolve(docsDir, "openapi.json");
const postmanPath = path.resolve(docsDir, "axivon-postman-collection.json");

fs.writeFileSync(openapiPath, JSON.stringify(openapi, null, 2), "utf8");
fs.writeFileSync(postmanPath, JSON.stringify(postman, null, 2), "utf8");

console.log("Successfully generated:");
console.log(`- ${openapiPath} (${Object.keys(openapi.paths).length} unique paths)`);
console.log(`- ${postmanPath} (${postman.item.length} folders, ${audited.length} requests)`);
