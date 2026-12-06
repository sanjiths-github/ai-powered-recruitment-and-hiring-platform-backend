// 1. One durable AI task is processed at a time across all worker processes.
import { database, transaction } from '../config/database.js';
import { notify } from '../infrastructure/queue/events.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { claimAiTask } from '../modules/ai/ai.repository.js';
import {
  executeAiTask,
  completeAiTask,
  assertApplicationTaskAccess,
} from '../modules/ai/ai.service.js';

export async function processOneAiTask(): Promise<boolean> {
  if (!env.AI_ENABLED) return false;
  // Exhausted leases become visible failures rather than permanently stuck RUNNING tasks.
  await database.aiTask.updateMany({
    where: {
      status: 'RUNNING',
      lockedUntil: { lt: new Date() },
      attempts: { gte: env.AI_MAX_RETRIES + 1 },
    },
    data: { status: 'FAILED', error: 'WORKER_LEASE_EXHAUSTED', lockedUntil: null },
  });
  const task = await claimAiTask();
  if (!task) return false;
  try {
    await assertApplicationTaskAccess(task);
    await completeAiTask(task, await executeAiTask(task));
  } catch (error) {
    const retryable =
      error instanceof AppError && error.status === 503 && error.code === 'AI_UNAVAILABLE';
    const status = retryable && task.attempts <= env.AI_MAX_RETRIES ? 'PENDING' : 'FAILED';
    await transaction(async (client) => {
      const updated = await client.aiTask.updateMany({
        where: { id: task.id, lockToken: task.lockToken, status: 'RUNNING' },
        data: {
          status,
          error: error instanceof AppError ? error.code : 'AI_PROCESSING_FAILED',
          lockedUntil: null,
          availableAt: new Date(Date.now() + Math.min(60000, 2000 * 2 ** task.attempts)),
        },
      });
      if (updated.count && status === 'FAILED')
        await notify(client, task.userId, 'ai:task-updated', { taskId: task.id, status });
    });
  }
  return true;
}
