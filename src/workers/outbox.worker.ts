// 1. At-least-once realtime delivery is backed by persistent notifications and history APIs.
import { database } from '../config/database.js';
import { socketServer, emitToUser } from '../sockets/socket-server.js';
import { conversationRecipients } from '../modules/conversations/conversation.service.js';

export async function dispatchOutbox(): Promise<void> {
  if (!socketServer) return;
  const events = await database.outboxEvent.findMany({
    where: { deliveredAt: null },
    orderBy: { createdAt: 'asc' },
    take: 100,
  });
  for (const event of events) {
    const user = await database.user.findFirst({
      where: { id: event.userId, deletedAt: null, suspendedAt: null },
    });
    const outer = event.data as Record<string, unknown>;
    const data =
      event.type === 'notification:new' ? (outer.data as Record<string, unknown>) : outer;
    let allowed = Boolean(user);
    if (typeof data.conversationId === 'string') {
      allowed =
        allowed && (await conversationRecipients(data.conversationId)).includes(event.userId);
    }
    if (allowed)
      await emitToUser(event.userId, event.type, { ...(event.data as object), eventId: event.id });
    await database.outboxEvent.update({
      where: { id: event.id },
      data: { deliveredAt: new Date() },
    });
  }
}
