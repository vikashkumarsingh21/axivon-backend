import { Router, Request, Response } from "express";
import { z } from "zod";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, blockCompletedInternWrites } from "../../middleware/auth";
import { requireInternalChatStaff, ALLOWED_INTERNAL_ROLES } from "../../lib/team-chat/auth";

export const teamChatRouter = Router();

// Protect all team-chat routes with authentication
teamChatRouter.use(requireAuth);
teamChatRouter.use(blockCompletedInternWrites);

// Middleware to ensure user is internal chat staff
teamChatRouter.use(async (req: Request, _res: Response, next) => {
  const { user, error } = await requireInternalChatStaff(req);
  if (error || !user) {
    return next(new ApiError(error?.status || 401, error?.message || "Internal chat access denied."));
  }
  next();
});

// ─── 1. DIRECTORY (GET /api/v1/team-chat/directory) ─────────────────────────
teamChatRouter.get(
  "/directory",
  asyncHandler(async (req: Request, res: Response) => {
    const currentUserId = req.user!.id;

    const staffMembers = await db.user.findMany({
      where: {
        id: { not: currentUserId },
        status: "ACTIVE",
        userRoles: {
          some: {
            role: {
              name: {
                in: Array.from(ALLOWED_INTERNAL_ROLES),
              },
            },
          },
        },
      },
      select: {
        id: true,
        name: true,
        email: true,
        department: true,
        avatarUrl: true,
        userRoles: {
          include: { role: true },
        },
      },
      orderBy: { name: "asc" },
    });

    const userDMs = await db.teamConversation.findMany({
      where: {
        isGroup: false,
        participants: {
          some: { userId: currentUserId },
        },
      },
      include: {
        participants: {
          select: {
            userId: true,
            lastReadAt: true,
          },
        },
      },
    });

    const dmInfoMap = new Map<string, { conversationId: string; unreadCount: number }>();

    if (userDMs.length > 0) {
      const dmConvIds = userDMs.map((c) => c.id);
      const lastReadByConv = new Map<string, Date>();
      let earliestLastRead = new Date();
      for (const conv of userDMs) {
        const myMembership = conv.participants.find((p) => p.userId === currentUserId);
        const lastRead = myMembership?.lastReadAt || new Date(0);
        lastReadByConv.set(conv.id, lastRead);
        if (lastRead < earliestLastRead) earliestLastRead = lastRead;
      }

      const unreadMessages = await db.teamMessage.findMany({
        where: {
          conversationId: { in: dmConvIds },
          senderId: { not: currentUserId },
          createdAt: { gt: earliestLastRead },
        },
        select: {
          conversationId: true,
          createdAt: true,
        },
      });

      const unreadCountByConv = new Map<string, number>();
      for (const msg of unreadMessages) {
        const threshold = lastReadByConv.get(msg.conversationId) || new Date(0);
        if (msg.createdAt > threshold) {
          unreadCountByConv.set(
            msg.conversationId,
            (unreadCountByConv.get(msg.conversationId) || 0) + 1
          );
        }
      }

      for (const conv of userDMs) {
        const otherParticipant = conv.participants.find((p) => p.userId !== currentUserId);
        if (otherParticipant) {
          dmInfoMap.set(otherParticipant.userId, {
            conversationId: conv.id,
            unreadCount: unreadCountByConv.get(conv.id) || 0,
          });
        }
      }
    }

    const directory = staffMembers.map((member) => {
      const dmInfo = dmInfoMap.get(member.id);
      const primaryRole = member.userRoles?.[0]?.role?.name || "EMPLOYEE";
      return {
        id: member.id,
        name: member.name,
        email: member.email,
        role: primaryRole,
        department: member.department,
        avatarUrl: member.avatarUrl,
        conversationId: dmInfo?.conversationId || null,
        unreadCount: dmInfo?.unreadCount || 0,
      };
    });

    res.status(200).json({ success: true, directory });
  })
);

// ─── 2. CONVERSATIONS (GET & POST /api/v1/team-chat/conversations) ───────────
teamChatRouter.get(
  "/conversations",
  asyncHandler(async (req: Request, res: Response) => {
    const currentUserId = req.user!.id;

    const conversations = await db.teamConversation.findMany({
      where: {
        participants: {
          some: { userId: currentUserId },
        },
      },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                email: true,
                department: true,
                avatarUrl: true,
              },
            },
          },
        },
        messages: {
          take: 1,
          orderBy: { createdAt: "desc" },
          include: {
            sender: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
      },
      orderBy: { updatedAt: "desc" },
    });

    const unreadCountByConv = new Map<string, number>();
    if (conversations.length > 0) {
      const convIds = conversations.map((c) => c.id);
      const lastReadByConv = new Map<string, Date>();
      let earliestLastRead = new Date();
      for (const conv of conversations) {
        const myMembership = conv.participants.find((p) => p.userId === currentUserId);
        const lastRead = myMembership?.lastReadAt || new Date(0);
        lastReadByConv.set(conv.id, lastRead);
        if (lastRead < earliestLastRead) earliestLastRead = lastRead;
      }

      const unreadMessages = await db.teamMessage.findMany({
        where: {
          conversationId: { in: convIds },
          senderId: { not: currentUserId },
          createdAt: { gt: earliestLastRead },
        },
        select: {
          conversationId: true,
          createdAt: true,
        },
      });

      for (const msg of unreadMessages) {
        const threshold = lastReadByConv.get(msg.conversationId) || new Date(0);
        if (msg.createdAt > threshold) {
          unreadCountByConv.set(
            msg.conversationId,
            (unreadCountByConv.get(msg.conversationId) || 0) + 1
          );
        }
      }
    }

    const formatted = conversations.map((conv) => {
        const otherParticipants = conv.participants.filter((p) => p.userId !== currentUserId);
        const otherUser = !conv.isGroup && otherParticipants.length > 0 ? otherParticipants[0].user : null;
        const unreadCount = unreadCountByConv.get(conv.id) || 0;

        const lastMessage = conv.messages[0] || null;

        return {
          id: conv.id,
          name: conv.isGroup ? conv.title : otherUser?.name || "Direct Message",
          isGroup: conv.isGroup,
          otherUser: otherUser
            ? {
                id: otherUser.id,
                name: otherUser.name,
                email: otherUser.email,
                department: otherUser.department,
                avatarUrl: otherUser.avatarUrl,
              }
            : null,
          participants: conv.participants.map((p) => ({
            id: p.user.id,
            name: p.user.name,
            email: p.user.email,
            department: p.user.department,
            avatarUrl: p.user.avatarUrl,
          })),
          lastMessage: lastMessage
            ? {
                id: lastMessage.id,
                content: lastMessage.content,
                senderId: lastMessage.senderId,
                senderName: lastMessage.sender.name,
                createdAt: lastMessage.createdAt,
              }
            : null,
          unreadCount,
          updatedAt: conv.updatedAt,
        };
      });

    res.status(200).json({ success: true, conversations: formatted });
  })
);

const createConvSchema = z.object({
  recipientId: z.string().optional(),
  participantIds: z.array(z.string()).optional(),
  name: z.string().max(100).optional(),
  isGroup: z.boolean().optional().default(false),
});

teamChatRouter.post(
  "/conversations",
  asyncHandler(async (req: Request, res: Response) => {
    const currentUserId = req.user!.id;
    const body = createConvSchema.parse(req.body);

    if (!body.isGroup && body.recipientId) {
      if (body.recipientId === currentUserId) {
        throw new ApiError(400, "Cannot start a conversation with yourself.");
      }

      // Check existing 1-on-1 DM
      const existing = await db.teamConversation.findFirst({
        where: {
          isGroup: false,
          AND: [
            { participants: { some: { userId: currentUserId } } },
            { participants: { some: { userId: body.recipientId } } },
          ],
        },
      });

      if (existing) {
        res.status(200).json({ success: true, conversation: existing, created: false });
        return;
      }

      const conversation = await db.teamConversation.create({
        data: {
          isGroup: false,
          participants: {
            create: [
              { userId: currentUserId },
              { userId: body.recipientId },
            ],
          },
        },
      });

      res.status(201).json({ success: true, conversation, created: true });
      return;
    }

    // Group conversation
    const participantIds = Array.from(new Set([...(body.participantIds || []), currentUserId]));
    const conversation = await db.teamConversation.create({
      data: {
        isGroup: true,
        title: body.name || "Group Discussion",
        participants: {
          create: participantIds.map((userId) => ({ userId })),
        },
      },
    });

    res.status(201).json({ success: true, conversation, created: true });
  })
);

// ─── 3. MESSAGES (GET & POST /api/v1/team-chat/conversations/:id/messages) ───
teamChatRouter.get(
  "/conversations/:id/messages",
  asyncHandler(async (req: Request, res: Response) => {
    const currentUserId = req.user!.id;
    const conversationId = req.params.id;

    // Strict participant isolation
    const membership = await db.teamConversationMember.findUnique({
      where: {
        conversationId_userId: {
          conversationId,
          userId: currentUserId,
        },
      },
    });

    if (!membership) {
      throw new ApiError(403, "Forbidden: You are not a participant in this conversation.");
    }

    const after = req.query.after as string | undefined;
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "50"), 10)));

    const where: any = { conversationId };
    if (after) {
      const afterDate = new Date(after);
      if (!isNaN(afterDate.getTime())) {
        where.createdAt = { gt: afterDate };
      }
    }

    const messages = await db.teamMessage.findMany({
      where,
      orderBy: { createdAt: "asc" },
      take: limit,
      include: {
        sender: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            department: true,
          },
        },
      },
    });

    // Update lastReadAt for current user
    await db.teamConversationMember.update({
      where: {
        conversationId_userId: {
          conversationId,
          userId: currentUserId,
        },
      },
      data: { lastReadAt: new Date() },
    });

    res.status(200).json({ success: true, messages });
  })
);

const messageSchema = z.object({
  content: z.string().min(1, "Message cannot be empty").max(5000),
});

teamChatRouter.post(
  "/conversations/:id/messages",
  asyncHandler(async (req: Request, res: Response) => {
    const currentUserId = req.user!.id;
    const conversationId = req.params.id;
    const body = messageSchema.parse(req.body);

    // Strict participant isolation
    const membership = await db.teamConversationMember.findUnique({
      where: {
        conversationId_userId: {
          conversationId,
          userId: currentUserId,
        },
      },
    });

    if (!membership) {
      throw new ApiError(403, "Forbidden: You are not a participant in this conversation.");
    }

    const message = await db.teamMessage.create({
      data: {
        conversationId,
        senderId: currentUserId,
        content: body.content.trim(),
      },
      include: {
        sender: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            department: true,
          },
        },
      },
    });

    await db.teamConversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });

    res.status(201).json({ success: true, message });
  })
);
