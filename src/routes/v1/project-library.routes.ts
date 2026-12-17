import { Router, type Response } from "express";
import path from "path";
import ExcelJS from "exceljs";
import { db } from "@/lib/db";
import { parseSingleMultipartUpload } from "@/lib/http/multipart";
import { uploadFile } from "@/lib/storage/object-storage";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, blockCompletedInternWrites } from "../../middleware/auth";
import {
  canUsePresentationMode,
  hasProjectLibraryArchiveAccess,
  hasProjectLibraryWriteAccess,
  sanitizeForExcel,
  sanitizeProjectRecord,
} from "@/lib/project-library/permissions";
export const projectLibraryRouter = Router();
projectLibraryRouter.use(requireAuth, blockCompletedInternWrites);
function apiError(
  res: Response,
  code: string,
  message: string,
  status: number,
) {
  return res
    .status(status)
    .json({ success: false, error: { code, message }, message });
}
function apiSuccess(
  res: Response,
  data: unknown,
  meta?: object,
  extra?: object,
  status = 200,
) {
  return res
    .status(status)
    .json({ success: true, data, ...(meta && { meta }), ...extra });
}
projectLibraryRouter.get(
  "/export",
  asyncHandler(async (req, res) => {
    const userContext = req.user!;
    const userRole = userContext.role;
    const canWrite = hasProjectLibraryWriteAccess(userRole);

    const { searchParams } = new URL(req.url, "http://localhost");
    const search = searchParams.get("search")?.trim() || "";
    const industry = searchParams.get("industry")?.trim() || "";

    const where: any = { isArchived: false };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { industry: { contains: search, mode: "insensitive" } },
      ];
    }
    if (industry && industry !== "ALL") {
      where.industry = { contains: industry, mode: "insensitive" };
    }

    const projects: any[] = await db.projectLibraryItem.findMany({
      where,
      orderBy: { completionDate: "desc" },
      include: canWrite
        ? {
            assets: true,
            documents: true,
          }
        : undefined,
    });

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Axivon Technologies — Project Library System";
    workbook.lastModifiedBy = userContext.name;
    workbook.created = new Date();
    workbook.modified = new Date();

    if (!canWrite) {
      // ─────────────────────────────────────────────────────────────
      // RESTRICTED EXCEL EXPORT FOR READ-ONLY USERS (BROKER, EMPLOYEE, ETC.)
      // Server-side strict restriction: exactly 1 sheet with ONLY 4 columns
      // ─────────────────────────────────────────────────────────────
      const sheet = workbook.addWorksheet("Completed Projects", {
        views: [{ state: "frozen", ySplit: 1 }],
      });

      sheet.columns = [
        { header: "Project Name", key: "name", width: 35 },
        { header: "Industry / Field", key: "industry", width: 28 },
        { header: "Live Website URL", key: "liveUrl", width: 45 },
        { header: "Completion Date", key: "completionDate", width: 20 },
      ];

      // Format header row
      const headerRow = sheet.getRow(1);
      headerRow.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
      headerRow.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF0F172A" }, // Slate-900
      };
      headerRow.alignment = { vertical: "middle", horizontal: "left" };
      headerRow.height = 28;

      projects.forEach((p) => {
        const row = sheet.addRow({
          name: sanitizeForExcel(p.name),
          industry: sanitizeForExcel(p.industry),
          liveUrl: sanitizeForExcel(p.liveUrl || "N/A"),
          completionDate: p.completionDate
            ? new Date(p.completionDate).toISOString().split("T")[0]
            : "N/A",
        });

        // Add hyperlink to URL cell if valid
        if (p.liveUrl && p.liveUrl.startsWith("http")) {
          const cell = row.getCell("liveUrl");
          cell.value = {
            text: sanitizeForExcel(p.liveUrl),
            hyperlink: p.liveUrl,
          };
          cell.font = { color: { argb: "FF2563EB" }, underline: true };
        }
      });

      sheet.autoFilter = "A1:D1";
    } else {
      // ─────────────────────────────────────────────────────────────
      // FULL PROFESSIONAL WORKBOOK FOR AUTHORIZED WRITE USERS
      // 4 Structured Sheets: Summary, Details, Timeline, Resources
      // ─────────────────────────────────────────────────────────────

      // Sheet 1: Project Summary
      const sheetSummary = workbook.addWorksheet("Project Summary", {
        views: [{ state: "frozen", ySplit: 1 }],
      });
      sheetSummary.columns = [
        { header: "Project ID", key: "id", width: 28 },
        { header: "Project Name", key: "name", width: 35 },
        { header: "Client / Company", key: "client", width: 28 },
        { header: "Industry", key: "industry", width: 24 },
        { header: "Project Type", key: "projectType", width: 28 },
        { header: "Status", key: "status", width: 16 },
        { header: "Completion Date", key: "completionDate", width: 18 },
        { header: "Live Website URL", key: "liveUrl", width: 45 },
      ];

      const hRow1 = sheetSummary.getRow(1);
      hRow1.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
      hRow1.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF0F172A" },
      };
      hRow1.alignment = { vertical: "middle", horizontal: "left" };
      hRow1.height = 28;

      // Sheet 2: Project Details
      const sheetDetails = workbook.addWorksheet("Project Details", {
        views: [{ state: "frozen", ySplit: 1 }],
      });
      sheetDetails.columns = [
        { header: "Project ID", key: "id", width: 28 },
        { header: "Project Overview", key: "overview", width: 45 },
        {
          header: "Business Requirements",
          key: "businessRequirement",
          width: 40,
        },
        { header: "Solution", key: "solution", width: 40 },
        { header: "Scope of Work", key: "scope", width: 35 },
        { header: "Deliverables", key: "deliverables", width: 35 },
        { header: "Features", key: "features", width: 40 },
        { header: "Technologies", key: "technologies", width: 35 },
        { header: "Frontend", key: "frontend", width: 25 },
        { header: "Backend", key: "backend", width: 25 },
        { header: "Database", key: "database", width: 25 },
        { header: "APIs & Integrations", key: "apis", width: 30 },
      ];

      const hRow2 = sheetDetails.getRow(1);
      hRow2.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
      hRow2.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF1E293B" },
      };
      hRow2.height = 28;

      // Sheet 3: Project Timeline
      const sheetTimeline = workbook.addWorksheet("Project Timeline", {
        views: [{ state: "frozen", ySplit: 1 }],
      });
      sheetTimeline.columns = [
        { header: "Project ID", key: "id", width: 28 },
        { header: "Project Name", key: "name", width: 32 },
        { header: "Start Date", key: "startDate", width: 18 },
        { header: "Completion Date", key: "completionDate", width: 18 },
        { header: "Project Status", key: "status", width: 16 },
        { header: "Created Date", key: "createdAt", width: 20 },
        { header: "Last Updated", key: "updatedAt", width: 20 },
      ];

      const hRow3 = sheetTimeline.getRow(1);
      hRow3.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
      hRow3.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF334155" },
      };
      hRow3.height = 28;

      // Sheet 4: Project Resources
      const sheetResources = workbook.addWorksheet("Project Resources", {
        views: [{ state: "frozen", ySplit: 1 }],
      });
      sheetResources.columns = [
        { header: "Project ID", key: "id", width: 28 },
        { header: "Project Name", key: "name", width: 32 },
        { header: "Resource Title", key: "resourceTitle", width: 30 },
        { header: "Resource Type", key: "resourceType", width: 20 },
        { header: "Resource Reference / URL", key: "resourceUrl", width: 45 },
      ];

      const hRow4 = sheetResources.getRow(1);
      hRow4.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
      hRow4.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF475569" },
      };
      hRow4.height = 28;

      // Populate sheets with sanitized values
      projects.forEach((p: any) => {
        // Summary
        const sumRow = sheetSummary.addRow({
          id: sanitizeForExcel(p.id),
          name: sanitizeForExcel(p.name),
          client: sanitizeForExcel(
            p.clientCompany || p.clientName || "Axivon Technologies",
          ),
          industry: sanitizeForExcel(p.industry),
          projectType: sanitizeForExcel(p.projectType || p.category),
          status: sanitizeForExcel(p.status),
          completionDate: p.completionDate
            ? new Date(p.completionDate).toISOString().split("T")[0]
            : "N/A",
          liveUrl: sanitizeForExcel(p.liveUrl || "N/A"),
        });
        if (p.liveUrl && p.liveUrl.startsWith("http")) {
          const cell = sumRow.getCell("liveUrl");
          cell.value = {
            text: sanitizeForExcel(p.liveUrl),
            hyperlink: p.liveUrl,
          };
          cell.font = { color: { argb: "FF2563EB" }, underline: true };
        }

        // Details
        sheetDetails.addRow({
          id: sanitizeForExcel(p.id),
          overview: sanitizeForExcel(p.overview || p.shortDescription),
          businessRequirement: sanitizeForExcel(p.businessRequirement || "N/A"),
          solution: sanitizeForExcel(p.solutionDelivered || "N/A"),
          scope: sanitizeForExcel(p.scopeOfWork || "N/A"),
          deliverables: sanitizeForExcel(p.deliverables || "N/A"),
          features: sanitizeForExcel((p.features || []).join("; ")),
          technologies: sanitizeForExcel((p.technologies || []).join(", ")),
          frontend: sanitizeForExcel((p.frontendTech || []).join(", ")),
          backend: sanitizeForExcel((p.backendTech || []).join(", ")),
          database: sanitizeForExcel((p.databaseTech || []).join(", ")),
          apis: sanitizeForExcel((p.apisAndIntegrations || []).join(", ")),
        });

        // Timeline
        sheetTimeline.addRow({
          id: sanitizeForExcel(p.id),
          name: sanitizeForExcel(p.name),
          startDate: p.startDate
            ? new Date(p.startDate).toISOString().split("T")[0]
            : "N/A",
          completionDate: p.completionDate
            ? new Date(p.completionDate).toISOString().split("T")[0]
            : "N/A",
          status: sanitizeForExcel(p.status),
          createdAt: new Date(p.createdAt).toISOString().split("T")[0],
          updatedAt: new Date(p.updatedAt).toISOString().split("T")[0],
        });

        // Resources (only non-sensitive public assets and verified docs)
        (p.assets || []).forEach((a: any) => {
          sheetResources.addRow({
            id: sanitizeForExcel(p.id),
            name: sanitizeForExcel(p.name),
            resourceTitle: sanitizeForExcel(a.title),
            resourceType: sanitizeForExcel(`Asset: ${a.assetType}`),
            resourceUrl: sanitizeForExcel(a.url),
          });
        });

        (p.documents || []).forEach((d: any) => {
          sheetResources.addRow({
            id: sanitizeForExcel(p.id),
            name: sanitizeForExcel(p.name),
            resourceTitle: sanitizeForExcel(d.title),
            resourceType: sanitizeForExcel(`Document: ${d.fileType || "File"}`),
            resourceUrl: sanitizeForExcel(d.fileUrl),
          });
        });
      });

      sheetSummary.autoFilter = "A1:H1";
      sheetDetails.autoFilter = "A1:L1";
      sheetTimeline.autoFilter = "A1:G1";
      sheetResources.autoFilter = "A1:E1";
    }

    // Generate buffer
    const buffer = await workbook.xlsx.writeBuffer();

    // Log audit event asynchronously
    db.projectLibraryAuditLog
      .create({
        data: {
          projectId: projects[0]?.id || "system",
          userId: userContext.id,
          userName: userContext.name,
          userRole,
          action: "EXCEL_EXPORTED",
          details: {
            projectCount: projects.length,
            scope: canWrite
              ? "FULL_EXCEL_WORKBOOK"
              : "RESTRICTED_READ_ONLY_SUMMARY",
          },
        },
      })
      .catch(() => {});

    const filename = canWrite
      ? `AxivonTech_Project_Library_Archive_${new Date().toISOString().split("T")[0]}.xlsx`
      : `AxivonTech_Completed_Projects_${new Date().toISOString().split("T")[0]}.xlsx`;

    return res
      .set({
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
      })
      .send(Buffer.from(buffer));
  }),
);

projectLibraryRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const userContext = req.user!;
    const userRole = userContext.role;
    const canWrite = hasProjectLibraryWriteAccess(userRole);

    const { searchParams } = new URL(req.url, "http://localhost");
    const search = searchParams.get("search")?.trim() || "";
    const industry = searchParams.get("industry")?.trim() || "";
    const year = searchParams.get("year")?.trim() || "";
    const category = searchParams.get("category")?.trim() || "";
    const showArchived = searchParams.get("archived") === "true";
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
    const limit = Math.min(
      50,
      Math.max(1, parseInt(searchParams.get("limit") || "12", 10)),
    );
    const skip = (page - 1) * limit;

    // Filter construction
    const where: any = {};

    // Only write users can see archived projects
    if (canWrite && showArchived) {
      where.isArchived = true;
    } else {
      where.isArchived = false;
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { industry: { contains: search, mode: "insensitive" } },
      ];
      // Full-access write users can also search by technologies, client, or features
      if (canWrite) {
        where.OR.push(
          { clientName: { contains: search, mode: "insensitive" } },
          { clientCompany: { contains: search, mode: "insensitive" } },
          { shortDescription: { contains: search, mode: "insensitive" } },
        );
      }
    }

    if (industry && industry !== "ALL") {
      where.industry = { contains: industry, mode: "insensitive" };
    }

    if (category && category !== "ALL" && canWrite) {
      where.category = { contains: category, mode: "insensitive" };
    }

    if (year && year !== "ALL") {
      const yr = parseInt(year, 10);
      if (!isNaN(yr)) {
        where.completionDate = {
          gte: new Date(`${yr}-01-01T00:00:00.000Z`),
          lte: new Date(`${yr}-12-31T23:59:59.999Z`),
        };
      }
    }

    const [rawItems, totalCount, allIndustries] = await Promise.all([
      canWrite
        ? db.projectLibraryItem.findMany({
            where,
            orderBy: { completionDate: "desc" },
            skip,
            take: limit,
            include: {
              createdBy: { select: { id: true, name: true, email: true } },
              updatedBy: { select: { id: true, name: true, email: true } },
              assets: true,
              _count: {
                select: { assets: true, documents: true, auditLogs: true },
              },
            },
          })
        : db.projectLibraryItem.findMany({
            where,
            orderBy: { completionDate: "desc" },
            skip,
            take: limit,
            select: {
              id: true,
              slug: true,
              name: true,
              industry: true,
              liveUrl: true,
              completionDate: true,
              status: true,
              thumbnailUrl: true,
            },
          }),
      db.projectLibraryItem.count({ where }),
      db.projectLibraryItem.findMany({
        where: { isArchived: false },
        select: { industry: true, completionDate: true },
      }),
    ]);

    // Distinct industries and years for filtering
    const industriesSet = new Set<string>();
    const yearsSet = new Set<number>();
    allIndustries.forEach((p) => {
      if (p.industry) industriesSet.add(p.industry);
      if (p.completionDate) {
        const y = new Date(p.completionDate).getFullYear();
        if (y > 2000) yearsSet.add(y);
      }
    });

    const industries = Array.from(industriesSet).sort();
    const years = Array.from(yearsSet).sort((a, b) => b - a);

    // Apply strict field-level sanitization for read-only users
    const sanitizedItems = rawItems.map((item) =>
      sanitizeProjectRecord(item, userRole),
    );

    // Role-dependent dashboard statistics
    const stats: any = {
      totalCompleted: allIndustries.length,
      availableIndustries: industries,
      availableYears: years,
    };

    if (canWrite) {
      const archivedCount = await db.projectLibraryItem.count({
        where: { isArchived: true },
      });
      stats.archivedCount = archivedCount;
      stats.byIndustry = industries.map((ind) => ({
        industry: ind,
        count: allIndustries.filter((p) => p.industry === ind).length,
      }));
    }

    return apiSuccess(res, {
      items: sanitizedItems,
      pagination: {
        page,
        limit,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limit) || 1,
      },
      stats,
      userRole,
      canWrite,
    });
  }),
);

projectLibraryRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const userContext = req.user!;
    const userRole = userContext.role;

    if (!hasProjectLibraryWriteAccess(userRole)) {
      return apiError(
        res,
        "FORBIDDEN",
        "Access denied: Write permission required to add projects to library",
        403,
      );
    }

    const body = req.body;

    const name = body.name?.trim();
    if (!name) {
      return apiError(res, "BAD_REQUEST", "Project name is required.", 400);
    }

    // Generate or validate slug
    let slug = body.slug
      ?.trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    if (!slug) {
      slug = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    }

    // Check duplicate slug
    const existing = await db.projectLibraryItem.findUnique({
      where: { slug },
    });
    if (existing) {
      return apiError(
        res,
        "CONFLICT",
        `A project with the identifier or slug "${slug}" already exists in the library.`,
        409,
      );
    }

    // Check duplicate by normalized liveUrl if provided
    if (body.liveUrl) {
      const normalizedUrl = body.liveUrl.trim().replace(/\/+$/, "");
      const duplicateUrl = await db.projectLibraryItem.findFirst({
        where: {
          liveUrl: {
            in: [normalizedUrl, `${normalizedUrl}/`],
          },
        },
      });
      if (duplicateUrl) {
        return apiError(
          res,
          "CONFLICT",
          `A project with the live URL "${body.liveUrl}" already exists ("${duplicateUrl.name}"). Link or update existing record instead.`,
          409,
        );
      }
    }

    const technologies = Array.from(
      new Set([
        ...(body.technologies || []),
        ...(body.frontendTech || []),
        ...(body.backendTech || []),
        ...(body.databaseTech || []),
        ...(body.frameworks || []),
        ...(body.languages || []),
      ]),
    ).filter(Boolean);

    const project = await db.projectLibraryItem.create({
      data: {
        slug,
        name,
        clientName: body.clientName?.trim() || null,
        clientCompany: body.clientCompany?.trim() || null,
        industry: body.industry?.trim() || "Technology",
        category: body.category?.trim() || "Web Development",
        projectType: body.projectType?.trim() || null,
        status: body.status?.trim() || "COMPLETED",
        startDate: body.startDate ? new Date(body.startDate) : null,
        completionDate: body.completionDate
          ? new Date(body.completionDate)
          : new Date(),
        liveUrl: body.liveUrl?.trim() || null,
        demoUrl: body.demoUrl?.trim() || null,
        clientPreviewUrl: body.clientPreviewUrl?.trim() || null,
        documentationUrl: body.documentationUrl?.trim() || null,
        githubUrl: body.githubUrl?.trim() || null,

        shortDescription:
          body.shortDescription?.trim() || `${name} completed project archive.`,
        overview: body.overview?.trim() || null,
        businessRequirement: body.businessRequirement?.trim() || null,
        problemStatement: body.problemStatement?.trim() || null,
        solutionDelivered: body.solutionDelivered?.trim() || null,
        objectives: body.objectives?.trim() || null,
        scopeOfWork: body.scopeOfWork?.trim() || null,
        deliverables: body.deliverables?.trim() || null,

        frontendTech: body.frontendTech || [],
        backendTech: body.backendTech || [],
        databaseTech: body.databaseTech || [],
        frameworks: body.frameworks || [],
        languages: body.languages || [],
        apisAndIntegrations: body.apisAndIntegrations || [],
        hostingPlatform: body.hostingPlatform?.trim() || null,
        devTools: body.devTools || [],
        additionalTech: body.additionalTech || [],
        technologies,

        features: body.features || [],

        thumbnailUrl: body.thumbnailUrl?.trim() || null,
        websiteScreenshots: body.websiteScreenshots || [],
        dashboardScreenshots: body.dashboardScreenshots || [],
        mobileScreenshots: body.mobileScreenshots || [],
        galleryImages: body.galleryImages || [],
        demoVideoUrl: body.demoVideoUrl?.trim() || null,

        presentationHighlights: body.presentationHighlights || [],
        presentationNotes: body.presentationNotes?.trim() || null,
        isPresentationReady: body.isPresentationReady !== false,

        internalNotes: body.internalNotes?.trim() || null,
        assignedTeam: body.assignedTeam?.trim() || null,
        projectOwner: body.projectOwner?.trim() || userContext.name,
        developmentDepartment:
          body.developmentDepartment?.trim() || userContext.department || null,
        deliveryNotes: body.deliveryNotes?.trim() || null,
        maintenanceInfo: body.maintenanceInfo?.trim() || null,
        qualityNotes: body.qualityNotes?.trim() || null,
        confidentialData: body.confidentialData?.trim() || null,

        deliveryConfirmation: body.deliveryConfirmation !== false,
        reviewStatus: body.reviewStatus?.trim() || "APPROVED",
        finalApprovedLink:
          body.finalApprovedLink?.trim() || body.liveUrl?.trim() || null,

        createdById: userContext.id,
        updatedById: userContext.id,

        auditLogs: {
          create: [
            {
              userId: userContext.id,
              userName: userContext.name,
              userRole,
              action: "PROJECT_CREATED",
              details: {
                name,
                slug,
                industry: body.industry,
                completionDate: body.completionDate,
              },
            },
          ],
        },
      },
    });

    return apiSuccess(
      res,
      project,
      undefined,
      { message: "Project record created successfully." },
      201,
    );
  }),
);

const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];

const MAX_FILE_SIZE = 15 * 1024 * 1024; // 15MB

projectLibraryRouter.post(
  "/upload",
  asyncHandler(async (req, res) => {
    const userContext = req.user!;
    const userRole = userContext.role;

    if (!hasProjectLibraryWriteAccess(userRole)) {
      return apiError(
        res,
        "FORBIDDEN",
        "Access denied: Write authorization required to upload project assets.",
        403,
      );
    }

    const file = await parseSingleMultipartUpload(req, {
      maxBytes: MAX_FILE_SIZE + 65536,
    });
    const projectId = file.fields.projectId?.trim() || null;
    const assetType = file.fields.assetType?.trim() || "GALLERY";
    const title = file.fields.title?.trim() || file.filename || "Project Asset";

    if (!file) {
      return apiError(res, "BAD_REQUEST", "No file provided for upload.", 400);
    }

    const mime = file.mimeType.toLowerCase();
    if (!ALLOWED_MIME_TYPES.includes(mime)) {
      return apiError(
        res,
        "BAD_REQUEST",
        `Unsupported file type (${mime}). Allowed: JPEG, PNG, WebP, GIF, PDF, DOCX.`,
        400,
      );
    }

    if (file.size > MAX_FILE_SIZE) {
      return apiError(
        res,
        "BAD_REQUEST",
        "File size exceeds the 15MB limit.",
        400,
      );
    }

    const buffer = file.buffer;

    const extMap: Record<string, string> = {
      "image/jpeg": ".jpg",
      "image/png": ".png",
      "image/webp": ".webp",
      "image/svg+xml": ".svg",
      "image/gif": ".gif",
      "application/pdf": ".pdf",
      "application/msword": ".doc",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
        ".docx",
    };

    const ext = extMap[mime] || path.extname(file.filename) || ".bin";
    const sanitizedBase = file.filename
      .replace(/\.[^/.]+$/, "")
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .toLowerCase();

    const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    const filename = `${sanitizedBase}-${uniqueSuffix}${ext}`;

    const subfolder = mime.startsWith("image/") ? "images" : "documents";
    const uploadRes = await uploadFile({
      key: `project-library/${subfolder}/${filename}`,
      buffer,
      contentType: mime,
      isPublic: true,
    });

    const publicUrl = uploadRes.url;

    let createdAsset = null;
    let createdDoc = null;

    if (projectId) {
      const projectExists = await db.projectLibraryItem.findUnique({
        where: { id: projectId },
      });

      if (projectExists) {
        if (mime.startsWith("image/")) {
          createdAsset = await db.projectLibraryAsset.create({
            data: {
              projectId,
              title,
              assetType,
              url: publicUrl,
              isPublic: true,
            },
          });
        } else {
          createdDoc = await db.projectLibraryDocument.create({
            data: {
              projectId,
              title,
              fileUrl: publicUrl,
              fileSize: file.size,
              fileType: mime,
              isConfidential: true,
              uploadedById: userContext.id,
            },
          });
        }

        // Log audit entry
        await db.projectLibraryAuditLog.create({
          data: {
            projectId,
            userId: userContext.id,
            userName: userContext.name,
            userRole,
            action: "MEDIA_UPLOADED",
            details: {
              filename,
              assetType,
              url: publicUrl,
            },
          },
        });
      }
    }

    return res.json({
      success: true,
      url: publicUrl,
      filename,
      title,
      assetType,
      size: file.size,
      mimeType: mime,
      asset: createdAsset,
      document: createdDoc,
    });
  }),
);

projectLibraryRouter.get(
  "/:id/presentation",
  asyncHandler(async (req, res) => {
    const userContext = req.user!;
    const userRole = userContext.role;

    if (!canUsePresentationMode(userRole)) {
      return apiError(
        res,
        "FORBIDDEN",
        "Access denied: Presentation mode requires authorized permissions.",
        403,
      );
    }

    const { id } = req.params;
    const project = await db.projectLibraryItem.findFirst({
      where: { OR: [{ id }, { slug: id }] },
      select: {
        id: true,
        slug: true,
        name: true,
        industry: true,
        category: true,
        projectType: true,
        completionDate: true,
        liveUrl: true,
        demoUrl: true,
        shortDescription: true,
        overview: true,
        solutionDelivered: true,
        features: true,
        technologies: true,
        thumbnailUrl: true,
        websiteScreenshots: true,
        mobileScreenshots: true,
        galleryImages: true,
        presentationHighlights: true,
        presentationNotes: true,
        isPresentationReady: true,
      },
    });

    if (!project) {
      return apiError(res, "NOT_FOUND", "Project record not found.", 404);
    }

    // Log audit entry asynchronously
    db.projectLibraryAuditLog
      .create({
        data: {
          projectId: project.id,
          userId: userContext.id,
          userName: userContext.name,
          userRole,
          action: "PRESENTATION_OPENED",
          details: {
            timestamp: new Date().toISOString(),
          },
        },
      })
      .catch(() => {});

    return apiSuccess(res, {
      presentation: {
        id: project.id,
        slug: project.slug,
        name: project.name,
        industry: project.industry,
        category: project.category,
        projectType: project.projectType || "Enterprise Web Solution",
        completionYear: project.completionDate
          ? new Date(project.completionDate).getFullYear()
          : undefined,
        liveUrl: project.liveUrl,
        demoUrl: project.demoUrl,
        shortDescription: project.shortDescription,
        overview: project.overview || project.shortDescription,
        solutionDelivered: project.solutionDelivered,
        features: project.features,
        technologies: project.technologies,
        thumbnailUrl: project.thumbnailUrl,
        screenshots: [
          ...(project.thumbnailUrl ? [project.thumbnailUrl] : []),
          ...(project.websiteScreenshots || []),
          ...(project.galleryImages || []),
        ],
        highlights:
          project.presentationHighlights.length > 0
            ? project.presentationHighlights
            : [
                `Successfully delivered and live in production`,
                `Engineered using modern scalable architecture`,
                `Mobile-first responsive design passing enterprise QA standards`,
              ],
        presenterGuidance: project.presentationNotes,
      },
    });
  }),
);

projectLibraryRouter.post(
  "/:id/restore",
  asyncHandler(async (req, res) => {
    const userContext = req.user!;
    const userRole = userContext.role;

    if (!hasProjectLibraryArchiveAccess(userRole)) {
      return apiError(
        res,
        "FORBIDDEN",
        "Access denied: Administrator or Executive authorization required to restore archived project records.",
        403,
      );
    }

    const { id } = req.params;
    const existing = await db.projectLibraryItem.findFirst({
      where: { OR: [{ id }, { slug: id }] },
    });

    if (!existing) {
      return apiError(res, "NOT_FOUND", "Project record not found.", 404);
    }

    const restored = await db.projectLibraryItem.update({
      where: { id: existing.id },
      data: {
        isArchived: false,
        archivedAt: null,
        archivedReason: null,
        updatedById: userContext.id,
        auditLogs: {
          create: [
            {
              userId: userContext.id,
              userName: userContext.name,
              userRole,
              action: "PROJECT_RESTORED",
              details: {
                restoredAt: new Date().toISOString(),
              },
            },
          ],
        },
      },
    });

    return apiSuccess(res, restored, undefined, {
      message: `Project "${restored.name}" restored successfully.`,
    });
  }),
);

projectLibraryRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const userContext = req.user!;
    const userRole = userContext.role;
    const canWrite = hasProjectLibraryWriteAccess(userRole);

    const { id } = req.params;

    // Search by ID or Slug
    const project = await db.projectLibraryItem.findFirst({
      where: {
        OR: [{ id }, { slug: id }],
      },
      include: canWrite
        ? {
            createdBy: { select: { id: true, name: true, email: true } },
            updatedBy: { select: { id: true, name: true, email: true } },
            assets: { orderBy: { displayOrder: "asc" } },
            documents: { orderBy: { createdAt: "desc" } },
            auditLogs: { orderBy: { createdAt: "desc" }, take: 20 },
          }
        : undefined,
    });

    if (!project || (project.isArchived && !canWrite)) {
      return apiError(
        res,
        "NOT_FOUND",
        "Project record not found in Project Library.",
        404,
      );
    }

    // For read-only users: strictly sanitize to the 4 permitted fields:
    // 1. Project Name
    // 2. Project Field / Industry
    // 3. Project Live URL
    // 4. Project Completion Date
    const result = sanitizeProjectRecord(project, userRole);

    return apiSuccess(res, {
      project: result,
      canWrite,
      userRole,
    });
  }),
);

projectLibraryRouter.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const userContext = req.user!;
    const userRole = userContext.role;

    if (!hasProjectLibraryWriteAccess(userRole)) {
      return apiError(
        res,
        "FORBIDDEN",
        "Access denied: Write permission required to edit project records",
        403,
      );
    }

    const { id } = req.params;
    const body = req.body;

    const existing = await db.projectLibraryItem.findFirst({
      where: { OR: [{ id }, { slug: id }] },
    });

    if (!existing) {
      return apiError(res, "NOT_FOUND", "Project record not found.", 404);
    }

    const technologies = Array.from(
      new Set([
        ...(body.technologies || existing.technologies || []),
        ...(body.frontendTech || existing.frontendTech || []),
        ...(body.backendTech || existing.backendTech || []),
        ...(body.databaseTech || existing.databaseTech || []),
        ...(body.frameworks || existing.frameworks || []),
        ...(body.languages || existing.languages || []),
      ]),
    ).filter(Boolean);

    const updated = await db.projectLibraryItem.update({
      where: { id: existing.id },
      data: {
        name: body.name?.trim() || existing.name,
        clientName:
          body.clientName !== undefined
            ? body.clientName?.trim()
            : existing.clientName,
        clientCompany:
          body.clientCompany !== undefined
            ? body.clientCompany?.trim()
            : existing.clientCompany,
        industry: body.industry?.trim() || existing.industry,
        category: body.category?.trim() || existing.category,
        projectType:
          body.projectType !== undefined
            ? body.projectType?.trim()
            : existing.projectType,
        status: body.status?.trim() || existing.status,
        startDate: body.startDate
          ? new Date(body.startDate)
          : existing.startDate,
        completionDate: body.completionDate
          ? new Date(body.completionDate)
          : existing.completionDate,
        liveUrl:
          body.liveUrl !== undefined ? body.liveUrl?.trim() : existing.liveUrl,
        demoUrl:
          body.demoUrl !== undefined ? body.demoUrl?.trim() : existing.demoUrl,
        clientPreviewUrl:
          body.clientPreviewUrl !== undefined
            ? body.clientPreviewUrl?.trim()
            : existing.clientPreviewUrl,
        documentationUrl:
          body.documentationUrl !== undefined
            ? body.documentationUrl?.trim()
            : existing.documentationUrl,
        githubUrl:
          body.githubUrl !== undefined
            ? body.githubUrl?.trim()
            : existing.githubUrl,

        shortDescription:
          body.shortDescription?.trim() || existing.shortDescription,
        overview:
          body.overview !== undefined
            ? body.overview?.trim()
            : existing.overview,
        businessRequirement:
          body.businessRequirement !== undefined
            ? body.businessRequirement?.trim()
            : existing.businessRequirement,
        problemStatement:
          body.problemStatement !== undefined
            ? body.problemStatement?.trim()
            : existing.problemStatement,
        solutionDelivered:
          body.solutionDelivered !== undefined
            ? body.solutionDelivered?.trim()
            : existing.solutionDelivered,
        objectives:
          body.objectives !== undefined
            ? body.objectives?.trim()
            : existing.objectives,
        scopeOfWork:
          body.scopeOfWork !== undefined
            ? body.scopeOfWork?.trim()
            : existing.scopeOfWork,
        deliverables:
          body.deliverables !== undefined
            ? body.deliverables?.trim()
            : existing.deliverables,

        frontendTech: body.frontendTech || existing.frontendTech,
        backendTech: body.backendTech || existing.backendTech,
        databaseTech: body.databaseTech || existing.databaseTech,
        frameworks: body.frameworks || existing.frameworks,
        languages: body.languages || existing.languages,
        apisAndIntegrations:
          body.apisAndIntegrations || existing.apisAndIntegrations,
        hostingPlatform:
          body.hostingPlatform !== undefined
            ? body.hostingPlatform?.trim()
            : existing.hostingPlatform,
        devTools: body.devTools || existing.devTools,
        additionalTech: body.additionalTech || existing.additionalTech,
        technologies,

        features: body.features || existing.features,

        thumbnailUrl:
          body.thumbnailUrl !== undefined
            ? body.thumbnailUrl?.trim()
            : existing.thumbnailUrl,
        websiteScreenshots:
          body.websiteScreenshots || existing.websiteScreenshots,
        dashboardScreenshots:
          body.dashboardScreenshots || existing.dashboardScreenshots,
        mobileScreenshots: body.mobileScreenshots || existing.mobileScreenshots,
        galleryImages: body.galleryImages || existing.galleryImages,
        demoVideoUrl:
          body.demoVideoUrl !== undefined
            ? body.demoVideoUrl?.trim()
            : existing.demoVideoUrl,

        presentationHighlights:
          body.presentationHighlights || existing.presentationHighlights,
        presentationNotes:
          body.presentationNotes !== undefined
            ? body.presentationNotes?.trim()
            : existing.presentationNotes,
        isPresentationReady:
          body.isPresentationReady !== undefined
            ? body.isPresentationReady
            : existing.isPresentationReady,

        internalNotes:
          body.internalNotes !== undefined
            ? body.internalNotes?.trim()
            : existing.internalNotes,
        assignedTeam:
          body.assignedTeam !== undefined
            ? body.assignedTeam?.trim()
            : existing.assignedTeam,
        projectOwner:
          body.projectOwner !== undefined
            ? body.projectOwner?.trim()
            : existing.projectOwner,
        developmentDepartment:
          body.developmentDepartment !== undefined
            ? body.developmentDepartment?.trim()
            : existing.developmentDepartment,
        deliveryNotes:
          body.deliveryNotes !== undefined
            ? body.deliveryNotes?.trim()
            : existing.deliveryNotes,
        maintenanceInfo:
          body.maintenanceInfo !== undefined
            ? body.maintenanceInfo?.trim()
            : existing.maintenanceInfo,
        qualityNotes:
          body.qualityNotes !== undefined
            ? body.qualityNotes?.trim()
            : existing.qualityNotes,
        confidentialData:
          body.confidentialData !== undefined
            ? body.confidentialData?.trim()
            : existing.confidentialData,

        deliveryConfirmation:
          body.deliveryConfirmation !== undefined
            ? body.deliveryConfirmation
            : existing.deliveryConfirmation,
        reviewStatus:
          body.reviewStatus !== undefined
            ? body.reviewStatus?.trim()
            : existing.reviewStatus,
        finalApprovedLink:
          body.finalApprovedLink !== undefined
            ? body.finalApprovedLink?.trim()
            : existing.finalApprovedLink,

        updatedById: userContext.id,

        auditLogs: {
          create: [
            {
              userId: userContext.id,
              userName: userContext.name,
              userRole,
              action: "PROJECT_UPDATED",
              details: {
                updatedFields: Object.keys(body),
              },
            },
          ],
        },
      },
    });

    return apiSuccess(res, updated, undefined, {
      message: "Project record updated successfully.",
    });
  }),
);

projectLibraryRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const userContext = req.user!;
    const userRole = userContext.role;

    if (!hasProjectLibraryArchiveAccess(userRole)) {
      return apiError(
        res,
        "FORBIDDEN",
        "Access denied: Administrator or Executive authorization required to archive project records.",
        403,
      );
    }

    const { id } = req.params;
    const existing = await db.projectLibraryItem.findFirst({
      where: { OR: [{ id }, { slug: id }] },
    });

    if (!existing) {
      return apiError(res, "NOT_FOUND", "Project record not found.", 404);
    }

    // Soft archive
    const archived = await db.projectLibraryItem.update({
      where: { id: existing.id },
      data: {
        isArchived: true,
        archivedAt: new Date(),
        archivedReason: "Archived via Project Library management portal",
        updatedById: userContext.id,
        auditLogs: {
          create: [
            {
              userId: userContext.id,
              userName: userContext.name,
              userRole,
              action: "PROJECT_ARCHIVED",
              details: {
                archivedAt: new Date().toISOString(),
              },
            },
          ],
        },
      },
    });

    return apiSuccess(res, archived, undefined, {
      message: `Project "${archived.name}" archived successfully.`,
    });
  }),
);
