// 1. Notifications and outbox events are written with the originating business transaction.
import type { Prisma } from '@prisma/client';
import type { Transaction } from '../../config/database.js';

export async function notify(
  client: Transaction,
  userId: string,
  type: string,
  data: Prisma.InputJsonValue,
): Promise<void> {
  const notification = await client.notification.create({ data: { userId, type, data } });
  await client.outboxEvent.create({
    data: {
      userId,
      type: 'notification:new',
      data: { id: notification.id, type, data },
    },
  });
  await client.outboxEvent.create({ data: { userId, type, data } });
}
