// 1. Reconnect recovery reads persisted messages using an authorized cursor.
import { Router } from 'express';
import { database } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { idParam, paginationSchema } from '../../utils/http.js';
import { assert } from '../../utils/errors.js';
import { sendMessageSchema, messageCursorSchema } from './conversation.schema.js';
import * as service from './conversation.service.js';
import { privateConversationWhere } from './conversation-policy.js';
import { z } from 'zod';

export const conversationRoutes = Router();
conversationRoutes.use(authenticate);
conversationRoutes.get('/', async (req, res) => {
  const current = actor(req);
  const { page, limit } = paginationSchema.parse(req.query);
  const filter = z
    .object({
      conversationId: z.string().uuid().optional(),
      applicationId: z.string().uuid().optional(),
    })
    .parse(req.query);
  const where = {
    ...privateConversationWhere(current),
    ...(filter.conversationId ? { id: filter.conversationId } : {}),
    ...(filter.applicationId ? { applicationId: filter.applicationId } : {}),
  };
  const conversations = await database.conversation.findMany({
    where,
    select: {
      id: true,
      applicationId: true,
      blocked: true,
      createdAt: true,
      assignedRecruiterId: true,
      epoch: true,
      participants: { where: { userId: current.id }, select: { fromEpoch: true } },
      application: {
        select: {
          job: { select: { title: true, company: { select: { name: true } } } },
          candidate: { select: { name: true } },
        },
      },
    },
    skip: (page - 1) * limit,
    take: limit,
    orderBy: { createdAt: 'desc' },
  });
  const data = await Promise.all(
    conversations.map(async (conversation) => ({
      ...conversation,
      unreadCount: await database.message.count({
        where: {
          conversationId: conversation.id,
          epoch: { gte: conversation.participants[0].fromEpoch },
          senderId: { not: current.id },
          receipts: { none: { userId: current.id, readAt: { not: null } } },
        },
      }),
    })),
  );
  res.json({ success: true, data });
});
conversationRoutes.get('/:id/messages', async (req, res) => {
  const id = idParam(req);
  const query = messageCursorSchema.parse(req.query);
  const conversation = await service.conversationAccess(actor(req), id);
  let cursor;
  if (query.cursor) {
    cursor = await database.message.findFirst({
      where: { id: query.cursor, conversationId: id, epoch: { gte: conversation.fromEpoch } },
    });
    assert(cursor, 422, 'INVALID_CURSOR', 'Cursor does not belong to this conversation.');
  }
  const data = await database.message.findMany({
    where: {
      conversationId: id,
      epoch: { gte: conversation.fromEpoch },
      ...(cursor
        ? {
            OR: [
              { createdAt: { lt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { lt: cursor.id } },
            ],
          }
        : {}),
    },
    include: {
      receipts: true,
      attachments: { select: { id: true, name: true, mime: true, size: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit,
  });
  res.json({
    success: true,
    data,
    nextCursor: data.length === query.limit ? data[data.length - 1].id : null,
  });
});
conversationRoutes.post('/:id/messages', validate(sendMessageSchema), async (req, res) => {
  res
    .status(201)
    .json({ success: true, data: await service.sendMessage(actor(req), idParam(req), req.body) });
});
conversationRoutes.post('/messages/:id/read', async (req, res) => {
  res.json({
    success: true,
    data: await service.acknowledgeMessage(actor(req), idParam(req), true),
  });
});
