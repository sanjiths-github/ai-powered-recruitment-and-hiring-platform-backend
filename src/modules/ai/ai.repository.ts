// 1. A transaction advisory lock serializes claims across worker processes.
import { randomUUID } from 'node:crypto';
import { database } from '../../config/database.js';
import { env } from '../../config/env.js';

export async function claimAiTask() {
  return database.$transaction(async (client) => {
    await client.$queryRaw`SELECT pg_advisory_xact_lock(8943201)::text`;
    const now = new Date();
    const running = await client.aiTask.count({
      where: { status: 'RUNNING', lockedUntil: { gt: now } },
    });
    if (running) return null;
    const task = await client.aiTask.findFirst({
      where: {
        availableAt: { lte: now },
        attempts: { lt: env.AI_MAX_RETRIES + 1 },
        OR: [{ status: 'PENDING' }, { status: 'RUNNING', lockedUntil: { lt: now } }],
      },
      orderBy: { createdAt: 'asc' },
    });
    if (!task) return null;
    return client.aiTask.update({
      where: { id: task.id },
      data: {
        status: 'RUNNING',
        attempts: { increment: 1 },
        lockToken: randomUUID(),
        lockedUntil: new Date(Date.now() + env.OLLAMA_TIMEOUT_MS + 120000),
      },
    });
  });
}
