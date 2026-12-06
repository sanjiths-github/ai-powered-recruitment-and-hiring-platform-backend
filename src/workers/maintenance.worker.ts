// 1. Local maintenance updates lifecycle statuses without deleting application history.
import { database, transaction } from '../config/database.js';
import { emitCompanyEvent } from '../modules/companies/company-profile.service.js';

export async function expireJobs(): Promise<void> {
  const due = await database.job.findMany({
    where: { status: { in: ['PUBLISHED', 'PAUSED'] }, deadline: { lte: new Date() } },
    select: { id: true, companyId: true },
  });
  for (const candidate of due)
    await transaction(async (client) => {
      const job = await client.job.findUnique({ where: { id: candidate.id } });
      if (!job || !['PUBLISHED', 'PAUSED'].includes(job.status) || job.deadline > new Date())
        return;
      await client.job.update({
        where: { id: job.id },
        data: { status: 'EXPIRED', lastUpdatedById: null },
      });
      await client.jobStatusHistory.create({
        data: {
          jobId: job.id,
          actorId: '00000000-0000-0000-0000-000000000000',
          fromStatus: job.status,
          toStatus: 'EXPIRED',
        },
      });
      await client.jobMatchingTask.updateMany({
        where: { jobId: job.id, status: { in: ['PENDING', 'RUNNING'] } },
        data: {
          status: 'FAILED',
          error: 'JOB_EXPIRED',
          revision: { increment: 1 },
          lockedUntil: null,
        },
      });
      await emitCompanyEvent(client, job.companyId, 'job:status-updated', { jobId: job.id });
    });
  await database.invitation.updateMany({
    where: { status: 'PENDING', expiresAt: { lte: new Date() } },
    data: { status: 'EXPIRED' },
  });
}

export async function cleanupExpiredCredentials(): Promise<void> {
  await transaction(async (client) => {
    await client.accountToken.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await client.consumedRefreshToken.deleteMany({
      where: { session: { expiresAt: { lt: new Date() } } },
    });
    await client.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await client.outboxEvent.deleteMany({
      where: { deliveredAt: { lt: new Date(Date.now() - 7 * 86400000) } },
    });
  });
}
