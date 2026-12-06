// 1. Socket.IO uses bearer tokens, restricted origins and server-owned private user rooms.
import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { z } from 'zod';
import { allowedOrigins } from '../config/origins.js';
import { authenticateToken } from '../middleware/authenticate.js';
import { AppError } from '../utils/errors.js';
import * as chat from '../modules/conversations/conversation.service.js';
import { sendMessageSchema } from '../modules/conversations/conversation.schema.js';
import type { Actor } from '../types/express.js';
import { database } from '../config/database.js';

export let socketServer: Server | undefined;

// Recheck outgoing sockets too: a logged-out session must stop receiving private events.
export async function emitToUser(userId: string, event: string, payload: unknown): Promise<void> {
  if (!socketServer) return;
  // Recheck company access at delivery time, including events queued before suspension.
  const outer = payload as Record<string, unknown>;
  const data = event === 'notification:new' ? (outer.data as Record<string, unknown>) : outer;
  if (typeof data?.conversationId === 'string') {
    try {
      const user = await database.user.findUniqueOrThrow({ where: { id: userId } });
      const access = await chat.conversationAccess(
        {
          id: userId,
          role: user.role,
          sessionId: '',
          emailVerified: Boolean(user.emailVerifiedAt),
        },
        data.conversationId,
      );
      const messageId =
        typeof data.messageId === 'string'
          ? data.messageId
          : event === 'message:new' && typeof data.id === 'string'
            ? data.id
            : null;
      if (messageId) {
        const message = await database.message.findUnique({ where: { id: messageId } });
        if (!message || message.epoch < access.fromEpoch) return;
      }
    } catch {
      return;
    }
  }
  let companyId = data?.companyId as string | undefined;
  if (!companyId && typeof data?.applicationId === 'string') {
    const application = await database.application.findUnique({
      where: { id: data.applicationId },
      select: { candidateId: true, job: { select: { companyId: true } } },
    });
    if (application && application.candidateId !== userId) companyId = application.job.companyId;
  }
  if (companyId && event !== 'company:team-updated') {
    const member = await database.companyMembership.findUnique({
      where: { userId_companyId: { userId, companyId } },
    });
    if (!member?.active || member.removedAt) return;
  }
  for (const socket of socketServer.sockets.sockets.values()) {
    if ((socket.data.actor as Actor).id !== userId) continue;
    try {
      await authenticateToken(socket.handshake.auth.token);
      socket.emit(event, payload);
    } catch {
      socket.disconnect(true);
    }
  }
}

export function initializeSockets(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: { origin: allowedOrigins(), credentials: true },
    maxHttpBufferSize: 20000,
  });
  socketServer = io;
  io.use(async (socket, next) => {
    try {
      socket.data.actor = await authenticateToken(
        z.string().max(4096).parse(socket.handshake.auth.token),
      );
      next();
    } catch {
      next(new Error('Authentication required.'));
    }
  });
  io.on('connection', (socket) => {
    const initial = socket.data.actor as Actor;
    void socket.join(`user:${initial.id}`);
    let events = 0;
    let windowStart = Date.now();

    // 2. Every event rechecks expiry, suspension and current session revocation.
    socket.use(async (_packet, next) => {
      try {
        if (Date.now() - windowStart > 60000) {
          events = 0;
          windowStart = Date.now();
        }
        events += 1;
        if (events > 120) throw new Error('Rate limited.');
        socket.data.actor = await authenticateToken(socket.handshake.auth.token);
        next();
      } catch {
        socket.disconnect(true);
        next(new Error('Session expired or rate limited.'));
      }
    });

    // 3. Typed handlers return safe acknowledgements; no unhandled promise rejections.
    function handle(
      event: string,
      operation: (payload: unknown, current: Actor) => Promise<unknown>,
    ) {
      socket.on(event, async (payload: unknown, acknowledgement?: (value: unknown) => void) => {
        try {
          const data = await operation(payload, socket.data.actor as Actor);
          if (typeof acknowledgement === 'function') acknowledgement({ success: true, data });
        } catch (error) {
          if (typeof acknowledgement === 'function')
            acknowledgement({
              success: false,
              error: {
                code: error instanceof AppError ? error.code : 'EVENT_REJECTED',
                message:
                  error instanceof AppError ? error.message : 'Invalid or unauthorized event.',
              },
            });
        }
      });
    }
    const conversationPayload = z.object({ conversationId: z.string().uuid() }).strict();
    handle('conversation:join', async (payload, current) => {
      const { conversationId } = conversationPayload.parse(payload);
      await chat.conversationAccess(current, conversationId);
      await socket.join(`conversation:${conversationId}`);
      return { conversationId };
    });
    handle('conversation:leave', async (payload) => {
      const { conversationId } = conversationPayload.parse(payload);
      await socket.leave(`conversation:${conversationId}`);
      return { conversationId };
    });
    handle('message:send', async (payload, current) => {
      const { conversationId, ...message } = sendMessageSchema
        .extend({ conversationId: z.string().uuid() })
        .parse(payload);
      const result = await chat.sendMessage(current, conversationId, message);
      socket.emit('message:ack', result);
      return result;
    });
    for (const event of ['message:delivered', 'message:read']) {
      handle(event, async (payload, current) => {
        const { messageId } = z.object({ messageId: z.string().uuid() }).strict().parse(payload);
        return chat.acknowledgeMessage(current, messageId, event === 'message:read');
      });
    }
    for (const [event, emitted] of [
      ['typing:start', 'typing:started'],
      ['typing:stop', 'typing:stopped'],
    ]) {
      handle(event, async (payload, current) => {
        const { conversationId } = conversationPayload.parse(payload);
        await chat.conversationAccess(current, conversationId, true);
        for (const recipient of await chat.conversationRecipients(conversationId)) {
          if (recipient !== current.id)
            await emitToUser(recipient, emitted, { conversationId, userId: current.id });
        }
        return {};
      });
    }
    handle('presence:update', async (payload, current) => {
      const { conversationId, online } = conversationPayload
        .extend({ online: z.boolean() })
        .parse(payload);
      await chat.conversationAccess(current, conversationId);
      for (const recipient of await chat.conversationRecipients(conversationId)) {
        if (recipient !== current.id)
          await emitToUser(recipient, 'presence:changed', {
            conversationId,
            userId: current.id,
            online,
          });
      }
      return {};
    });
  });
  return io;
}
