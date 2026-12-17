import { dispatchEmailWithStatus } from "@/lib/email/dispatch";
import { websiteUrl } from "@/config/website-url";
import type { Request } from "express";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";
import { z } from "zod";
import crypto from "crypto";
import { hashPassword } from "@/lib/auth/password";

const createBrokerSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  email: z.string().email("Invalid email address"),
  phone: z.string().optional().nullable(),
  whatsapp: z.string().optional().nullable(),
  password: z.string().min(6, "Password must be at least 6 characters"),
  companyName: z.string().optional().nullable(),
  designation: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  state: z.string().optional().nullable(),
  country: z.string().optional().nullable(),
  website: z.string().optional().nullable(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional().default("ACTIVE"),
});

export async function GET(req: Request) {
  const adminId = req.user!.id;
  await requirePermission(adminId, "users:read");

  const { searchParams } = new URL(req.originalUrl, "http://localhost");
  const search = searchParams.get("search") || "";
  const statusFilter = searchParams.get("status") || "";
  const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
  const limit = Math.max(1, parseInt(searchParams.get("limit") || "10"));
  const skip = (page - 1) * limit;

  const where: any = {
    userRoles: {
      some: { role: { name: { in: ["BUSINESS_PARTNER", "BROKER"] } } },
    },
  };

  if (statusFilter) {
    where.status = statusFilter;
  }

  if (search) {
    where.OR = [
      { name: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
      {
        brokerProfile: {
          referralCode: { contains: search, mode: "insensitive" },
        },
      },
      {
        brokerProfile: {
          companyName: { contains: search, mode: "insensitive" },
        },
      },
    ];
  }

  const [brokers, total] = await Promise.all([
    db.user.findMany({
      where,
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        status: true,
        createdAt: true,
        brokerProfile: {
          select: {
            id: true,
            partnerId: true,
            referralCode: true,
            companyName: true,
            designation: true,
            city: true,
            state: true,
            country: true,
            website: true,
          },
        },
        _count: {
          select: {
            ownedLeads: true,
            ownedOpportunities: true,
          },
        },
      },
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
    }),
    db.user.count({ where }),
  ]);

  return Response.json({
    data: brokers,
    meta: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
  });
}

export async function POST(req: Request) {
  const adminId = req.user!.id;
  await requirePermission(adminId, "users:write");

  const body = req.body;
  const validatedData = createBrokerSchema.parse(body);

  const existingEmail = await db.user.findUnique({
    where: { email: validatedData.email },
  });
  if (existingEmail) {
    throw new ApiError(
      409,
      "An account with this email address already exists.",
    );
  }

  let brokerRole = await db.role.findFirst({
    where: { name: { in: ["BUSINESS_PARTNER", "BROKER"] } },
    orderBy: { name: "asc" }, // prefers BUSINESS_PARTNER if present
  });
  if (!brokerRole) {
    brokerRole = await db.role.create({
      data: {
        name: "BUSINESS_PARTNER",
        description: "Business Partner / Broker",
      },
    });
  }

  const safeName =
    validatedData.name
      .split(" ")[0]
      .replace(/[^A-Za-z0-9]/g, "")
      .substring(0, 5)
      .toUpperCase() || "BRK";
  const referralCode = `AXP-${safeName}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
  const partnerId = `AXP-${new Date().getFullYear()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const passwordHash = await hashPassword(validatedData.password);
  const status = validatedData.status || "ACTIVE";

  // Create the User and the associated BrokerProfile
  // Start a transaction since we are dealing with multiple things.
  const newBroker = await db.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        name: validatedData.name,
        email: validatedData.email,
        passwordHash,
        phone: validatedData.phone || null,
        status,
        userRoles: {
          create: {
            role: { connect: { id: brokerRole.id } },
          },
        },
        brokerProfile: {
          create: {
            referralCode,
            partnerId,
            companyName: validatedData.companyName || null,
            designation: validatedData.designation || null,
            whatsapp: validatedData.whatsapp || null,
            city: validatedData.city || null,
            state: validatedData.state || null,
            country: validatedData.country || null,
            website: validatedData.website || null,
          },
        },
      },
      select: {
        id: true,
        name: true,
        email: true,
        status: true,
        phone: true,
        brokerProfile: {
          select: {
            id: true,
            partnerId: true,
            referralCode: true,
            companyName: true,
          },
        },
      },
    });

    await tx.auditLog.create({
      data: {
        userId: adminId,
        action: "BROKER_CREATED",
        resource: "User",
        details: {
          brokerId: user.id,
          name: user.name,
          email: user.email,
          companyName: validatedData.companyName,
        },
      },
    });

    return user;
  });

  const welcome = newBroker.status === "ACTIVE" ? await dispatchEmailWithStatus({
    to: newBroker.email, templateKey: "WELCOME_EMAIL", eventKey: "broker-welcome:" + newBroker.id,
    variables: { name: newBroker.name, loginUrl: websiteUrl(req.hostname) + "/login" },
  }) : null;
  return Response.json({ data: newBroker, emailSent: welcome?.emailSent ?? false, emailError: welcome?.emailError ?? null }, { status: 201 });
}
