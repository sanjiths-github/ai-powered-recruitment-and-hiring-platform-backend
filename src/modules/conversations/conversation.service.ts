// 1. Conversation access follows the persisted application and current company membership.
import type { z } from 'zod';
import { database, transaction, type Transaction } from '../../config/database.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';
import { notify } from '../../infrastructure/queue/events.js';
import type { Actor } from '../../types/express.js';
import type { sendMessageSchema } from './conversation.schema.js';

export async function conversationAccess(
  current: Actor,
  id: string,
  write = false,
  client: Transaction = database,
) {
  const conversation = await client.conversation.findUnique({
    where: { id },
    include: { application: { include: { job: true } } },
  });
  assert(conversation, 404, 'NOT_FOUND', 'Conversation not found.');
  const participant = await client.conversationParticipant.findUnique({
    where: { conversationId_userId: { conversationId: id, userId: current.id } },
  });
  assert(participant && !participant.revokedAt, 404, 'NOT_FOUND', 'Conversation not found.');
  if (conversation.application.candidateId !== current.id) {
    assert(current.role === 'RECRUITER', 404, 'NOT_FOUND', 'Conversation not found.');
    await companyAccess(current, conversation.application.job.companyId, write, client);
  }
  assert(
    !write || !conversation.blocked,
    403,
    'CONVERSATION_BLOCKED',
    'This conversation is blocked.',
  );
  return { ...conversation, fromEpoch: participant.fromEpoch };
}

export async function conversationRecipients(id: string, client: Transaction = database) {
  const conversation = await client.conversation.findUnique({
    where: { id },
    include: {
      application: { include: { job: true } },
      participants: { where: { revokedAt: null }, include: { user: true } },
    },
  });
  if (!conversation) return [];
  const result: string[] = [];
  for (const p of conversation.participants) {
    if (p.user.deletedAt || p.user.suspendedAt) continue;
    if (p.userId === conversation.application.candidateId) result.push(p.userId);
    else {
      const member = await client.companyMembership.findFirst({
        where: {
          userId: p.userId,
          companyId: conversation.application.job.companyId,
          active: true,
          removedAt: null,
          role: { not: 'VIEWER' },
        },
      });
      if (member) result.push(p.userId);
    }
  }
  return result;
}

// 2. Persistence, notifications and durable delivery events commit before acknowledgement.
export async function sendMessage(
  current: Actor,
  conversationId: string,
  input: z.infer<typeof sendMessageSchema>,
) {
  return transaction(async (client) => {
    const conversation = await conversationAccess(current, conversationId, true, client);
    const existing = await client.message.findUnique({
      where: { senderId_clientId: { senderId: current.id, clientId: input.clientId } },
      include: { attachments: { select: { id: true } } },
    });
    if (existing) {
      assert(existing.epoch >= conversation.fromEpoch, 404, 'NOT_FOUND', 'Message not found.');
      assert(
        existing.conversationId === conversationId &&
          existing.text === input.text &&
          existing.replyToId === (input.replyToId ?? null) &&
          existing.attachments
            .map((a) => a.id)
            .sort()
            .join(',') === [...(input.attachmentIds ?? [])].sort().join(','),
        409,
        'IDEMPOTENCY_CONFLICT',
        'The clientId is already used by a different message.',
      );
      return existing;
    }
    const recent = await client.message.count({
      where: { senderId: current.id, createdAt: { gt: new Date(Date.now() - 60000) } },
    });
    assert(recent < 30, 429, 'MESSAGE_RATE_LIMIT', 'Message allowance reached. Try again shortly.');
    const attachmentIds = input.attachmentIds ?? [];
    if (input.replyToId) {
      const parent = await client.message.findFirst({
        where: { id: input.replyToId, conversationId, epoch: { gte: conversation.fromEpoch } },
      });
      assert(parent, 404, 'NOT_FOUND', 'Reply message is unavailable in this conversation.');
    }
    const attachments = await client.messageAttachment.findMany({
      where: {
        id: { in: attachmentIds },
        conversationId,
        uploadedBy: current.id,
        messageId: null,
        epoch: conversation.epoch,
      },
    });
    assert(
      attachments.length === attachmentIds.length,
      422,
      'INVALID_ATTACHMENT',
      'Select your unshared attachments from this conversation.',
    );
    const message = await client.message.create({
      data: {
        conversationId,
        senderId: current.id,
        clientId: input.clientId,
        text: input.text,
        replyToId: input.replyToId,
        epoch: conversation.epoch,
      },
    });
    await client.messageAttachment.updateMany({
      where: { id: { in: attachmentIds } },
      data: { messageId: message.id },
    });
    const data = {
      id: message.id,
      conversationId,
      senderId: current.id,
      clientId: message.clientId,
      text: message.text,
      replyToId: message.replyToId,
      createdAt: message.createdAt.toISOString(),
    };
    for (const userId of await conversationRecipients(conversationId, client)) {
      await client.outboxEvent.create({ data: { userId, type: 'message:new', data } });
      if (userId !== current.id)
        await notify(client, userId, 'message:received', { conversationId, messageId: message.id });
    }
    return message;
  });
}

// 3. Delivery and read state are recorded only after recipient acknowledgements.
export async function acknowledgeMessage(current: Actor, messageId: string, read: boolean) {
  return transaction(async (client) => {
    const message = await client.message.findUnique({ where: { id: messageId } });
    assert(message, 404, 'NOT_FOUND', 'Message not found.');
    const conversation = await conversationAccess(current, message.conversationId, false, client);
    assert(message.epoch >= conversation.fromEpoch, 404, 'NOT_FOUND', 'Message not found.');
    assert(
      message.senderId !== current.id,
      422,
      'INVALID_RECEIPT',
      'A sender cannot acknowledge their own message.',
    );
    const key = { messageId, userId: current.id };
    const now = new Date();
    const existing = await client.messageReceipt.findUnique({ where: { messageId_userId: key } });
    const receipt = await client.messageReceipt.upsert({
      where: { messageId_userId: key },
      create: { ...key, deliveredAt: now, readAt: read ? now : null },
      update: {
        deliveredAt: existing?.deliveredAt ?? now,
        ...(read && !existing?.readAt ? { readAt: now } : {}),
      },
    });
    await client.outboxEvent.create({
      data: {
        userId: message.senderId,
        type: read ? 'message:read' : 'message:delivered',
        data: { conversationId: message.conversationId, messageId, userId: current.id },
      },
    });
    return receipt;
  });
}
