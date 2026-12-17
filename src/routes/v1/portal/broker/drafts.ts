import type { Request } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requireBroker, apiSuccess, ApiError } from "@/lib/api/broker";

const saveDraftSchema = z.object({
  draftType: z.string().refine((val) => val === "PROJECT" || val === "LEAD", {
    message: "draftType must be 'PROJECT' or 'LEAD'.",
  }),
  data: z.record(z.string(), z.unknown()),
  title: z.string().optional().default("Untitled Draft"),
  expectedVersion: z.number().int().nonnegative().optional(),
});

function serializeDraft(row: {
  id: string;
  draftType: string;
  title: string;
  data: unknown;
  version: number;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    draftType: row.draftType,
    title: row.title,
    data: row.data,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function GET(req: Request) {
  const { brokerProfile } = await requireBroker(req);
  const { searchParams } = new URL(req.originalUrl, "http://localhost");
  const draftType = searchParams.get("type");

  const rows = await db.brokerDraft.findMany({
    where: {
      brokerProfileId: brokerProfile.id,
      ...(draftType ? { draftType } : {}),
    },
    orderBy: { updatedAt: "desc" },
  });

  return apiSuccess({ drafts: rows.map(serializeDraft) });
}

export async function POST(req: Request) {
  const { brokerProfile } = await requireBroker(req);
  const validated = saveDraftSchema.safeParse(req.body);
  if (!validated.success) {
    throw new ApiError(
      400,
      validated.error.issues[0]?.message || "Invalid draft payload.",
    );
  }

  const { draftType, data, title, expectedVersion } = validated.data;

  const saved = await db.$transaction(async (tx) => {
    const existing = await tx.brokerDraft.findUnique({
      where: {
        brokerProfileId_draftType: {
          brokerProfileId: brokerProfile.id,
          draftType,
        },
      },
    });

    if (expectedVersion === 0 && existing) {
      throw new ApiError(409, "A draft already exists. Review it before saving.",
        { currentVersion: existing.version, currentDraft: serializeDraft(existing) }, "DRAFT_VERSION_CONFLICT");
    }
    if (expectedVersion !== undefined && expectedVersion > 0) {
      if (!existing) {
        throw new ApiError(
          409,
          "Draft was deleted in another tab. Please reload or save as a new draft.",
          { currentVersion: null, currentDraft: null },
          "DRAFT_VERSION_CONFLICT",
        );
      }
      if (existing.version !== expectedVersion) {
        throw new ApiError(
          409,
          "Draft has been modified in another tab. Please review the latest version.",
          { currentVersion: existing.version, currentDraft: serializeDraft(existing) },
          "DRAFT_VERSION_CONFLICT",
        );
      }
    }

    if (!existing) {
      const inserted = await tx.brokerDraft.createMany({
        data: { brokerProfileId: brokerProfile.id, draftType, title, data: data as Prisma.InputJsonValue, version: 1 },
        skipDuplicates: true,
      });
      const latest = await tx.brokerDraft.findUniqueOrThrow({
        where: { brokerProfileId_draftType: { brokerProfileId: brokerProfile.id, draftType } },
      });
      if (!inserted.count) {
        throw new ApiError(409, "Draft was created concurrently in another tab.",
          { currentVersion: latest.version, currentDraft: serializeDraft(latest) }, "DRAFT_VERSION_CONFLICT");
      }
      return latest;
    }

    const updated = await tx.brokerDraft.updateMany({
      where: {
        id: existing.id,
        version: existing.version,
      },
      data: {
        title,
        data: data as Prisma.InputJsonValue,
        version: { increment: 1 },
      },
    });

    if (updated.count === 0) {
      const latest = await tx.brokerDraft.findUnique({
        where: { id: existing.id },
      });
      throw new ApiError(
        409,
        "Draft was modified concurrently in another tab.",
        {
          currentVersion: latest?.version ?? null,
          currentDraft: latest ? serializeDraft(latest) : null,
        },
        "DRAFT_VERSION_CONFLICT",
      );
    }

    return tx.brokerDraft.findUniqueOrThrow({
      where: { id: existing.id },
    });
  });

  return apiSuccess({
    draft: serializeDraft(saved),
    message: "Draft saved successfully.",
  });
}

export async function DELETE(req: Request) {
  const { brokerProfile } = await requireBroker(req);
  const { searchParams } = new URL(req.originalUrl, "http://localhost");
  const draftId = searchParams.get("id");
  const draftType = searchParams.get("type");
  const versionParam = searchParams.get("version");
  const expectedVersion = versionParam !== null ? Number(versionParam) : undefined;

  if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion <= 0)) {
    throw new ApiError(400, "Invalid version parameter.");
  }

  await db.$transaction(async (tx) => {
    const whereClause: Prisma.BrokerDraftWhereInput = {
      brokerProfileId: brokerProfile.id,
      ...(draftId ? { id: draftId } : {}),
      ...(draftType ? { draftType } : {}),
    };

    if (expectedVersion !== undefined) {
      const deleted = await tx.brokerDraft.deleteMany({
        where: { ...whereClause, version: expectedVersion },
      });
      if (deleted.count === 0) {
        const latest = await tx.brokerDraft.findFirst({ where: whereClause });
        throw new ApiError(
          409,
          "Draft was modified or already deleted in another tab.",
          {
            currentVersion: latest?.version ?? null,
            currentDraft: latest ? serializeDraft(latest) : null,
          },
          "DRAFT_VERSION_CONFLICT",
        );
      }
      return;
    }

    await tx.brokerDraft.deleteMany({ where: whereClause });
  });

  return apiSuccess({ message: "Draft cleared successfully." });
}
