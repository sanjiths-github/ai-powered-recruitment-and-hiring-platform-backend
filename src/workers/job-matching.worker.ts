// 1. A durable revision and lease fence matching completion after job requirements change.
import { randomUUID } from 'node:crypto';
import { database, transaction } from '../config/database.js';
import { runDiscoveryMatching } from '../modules/job-matching/discovery-calculation.service.js';
import { emitCompanyEvent } from '../modules/companies/company-profile.service.js';
import { AppError } from '../utils/errors.js';
export async function processOneMatchingTask(): Promise<boolean> {
  const row = await database.jobMatchingTask.findFirst({
    where: { OR: [{ status: 'PENDING' }, { status: 'RUNNING', lockedUntil: { lt: new Date() } }] },
    orderBy: { updatedAt: 'asc' },
    include: { job: { select: { companyId: true } } },
  });
  if (!row) return false;
  const lockToken = randomUUID();
  const claim = await database.jobMatchingTask.updateMany({
    where: {
      jobId: row.jobId,
      revision: row.revision,
      OR: [{ status: 'PENDING' }, { status: 'RUNNING', lockedUntil: { lt: new Date() } }],
    },
    data: { status: 'RUNNING', lockToken, lockedUntil: new Date(Date.now() + 180000) },
  });
  if (!claim.count) return true;
  try {
    const user = await database.user.findUniqueOrThrow({ where: { id: row.requestedBy } });
    if (user.deletedAt || user.suspendedAt)
      throw new AppError(403, 'ACCOUNT_UNAVAILABLE', 'The requesting account is unavailable.');
    await runDiscoveryMatching(
      {
        id: user.id,
        role: user.role,
        emailVerified: Boolean(user.emailVerifiedAt),
        sessionId: 'matching-worker',
      },
      row.jobId,
      {revision:row.revision,lockToken},
    );
    await transaction(async (client) => {
      const updated = await client.jobMatchingTask.updateMany({
        where: { jobId: row.jobId, revision: row.revision, lockToken, status: 'RUNNING' },
        data: { status: 'COMPLETED', completedAt: new Date(), lockedUntil: null, error: null },
      });
      if (updated.count)
        await emitCompanyEvent(client, row.job.companyId, 'match:completed', { jobId: row.jobId });
    });
  } catch (error) {
    await transaction(async (client) => {
      const updated = await client.jobMatchingTask.updateMany({
        where: { jobId: row.jobId, revision: row.revision, lockToken, status: 'RUNNING' },
        data: {
          status: 'FAILED',
          error: error instanceof AppError ? error.code : 'MATCHING_FAILED',
          lockedUntil: null,
        },
      });
      if (updated.count)
        await emitCompanyEvent(client, row.job.companyId, 'match:failed', { jobId: row.jobId });
    });
  }
  return true;
}
