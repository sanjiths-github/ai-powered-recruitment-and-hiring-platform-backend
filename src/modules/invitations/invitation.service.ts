import type { z } from 'zod';
import { database, transaction, type Transaction } from '../../config/database.js';
import { env } from '../../config/env.js';
import { assert } from '../../utils/errors.js';
import type { Actor } from '../../types/express.js';
import { notify } from '../../infrastructure/queue/events.js';
import { reserveUsage } from '../subscriptions/usage.service.js';
import {
  discoveryJob,
  discoveryCompany,
  discoverableCandidateWhere,
} from '../job-matching/discovery-policy.js';
import { applicationJobAccess } from '../applications/applicant-policy.js';
import { emitCompanyEvent } from '../companies/company-profile.service.js';
import type { invitationInput, invitationQuery } from '../job-matching/discovery.schema.js';

async function reserveInvitation(client: Transaction, current: Actor, companyId: string) {
  const recent = await client.auditLog.count({
    where: {
      actorId: current.id,
      action: 'CANDIDATE_INVITATION_SENT',
      createdAt: { gte: new Date(Date.now() - 3600000) },
    },
  });
  assert(
    recent < env.INVITATION_HOURLY_LIMIT,
    429,
    'INVITATION_RATE_LIMIT',
    'Hourly invitation limit reached. Try again later.',
  );
  await reserveUsage(client, current.id, 'INVITATION', companyId);
}
async function notifyInvitation(
  client: Transaction,
  invitation: { id: string; candidateId: string; jobId: string; message: string; expiresAt: Date },
  job: { companyId: string; title: string; company: { name: string } },
) {
  await notify(client, invitation.candidateId, 'invitation:received', {
    invitationId: invitation.id,
    jobId: invitation.jobId,
    company: job.company.name,
    jobTitle: job.title,
    message: invitation.message,
    expiresAt: invitation.expiresAt.toISOString(),
    jobUrl: `${env.API_PREFIX}/jobs/${invitation.jobId}`,
    respondUrl: `${env.API_PREFIX}/invitations/${invitation.id}`,
  });
  await emitCompanyEvent(client, job.companyId, 'invitation:created', {
    invitationId: invitation.id,
    jobId: invitation.jobId,
  });
  await emitCompanyEvent(client, job.companyId, 'subscription:usage-updated');
}

// 1. Reservation, uniqueness, notification and audit commit together.
export async function inviteCandidate(current: Actor, input: z.infer<typeof invitationInput>) {
  return transaction(async (client) => {
    const job = await discoveryJob(current, input.jobId, client);
    const candidate = await client.candidateProfile.findFirst({
      where: { userId: input.candidateId, ...discoverableCandidateWhere(job.companyId) },
    });
    assert(candidate, 404, 'PROFILE_UNAVAILABLE', 'Discoverable candidate not found.');
    assert(
      candidate.invitationsEnabled,
      403,
      'INVITATIONS_DISABLED',
      'The candidate is not accepting invitations.',
    );
    assert(
      await client.match.findUnique({
        where: { candidateId_jobId: { candidateId: candidate.userId, jobId: job.id } },
      }),
      404,
      'MATCH_REQUIRED',
      'Review a matching profile before inviting.',
    );
    assert(
      !(await client.application.findUnique({
        where: { candidateId_jobId: { candidateId: candidate.userId, jobId: job.id } },
      })),
      409,
      'APPLICATION_EXISTS',
      'This candidate already applied. Open the submitted application.',
    );
    const existing = await client.invitation.findUnique({
      where: { candidateId_jobId: { candidateId: candidate.userId, jobId: job.id } },
    });
    if (existing) {
      assert(
        existing.status === 'PENDING' && existing.expiresAt > new Date(),
        409,
        'INVITATION_EXISTS',
        'An invitation already exists. Use its permitted tracking actions.',
      );
      return existing;
    }
    const expiresAt = input.expiresAt
      ? new Date(input.expiresAt)
      : new Date(Date.now() + 14 * 86400000);
    assert(
      expiresAt.getTime() > Date.now() + 3600000 &&
        expiresAt.getTime() <= Date.now() + 30 * 86400000,
      422,
      'INVALID_EXPIRATION',
      'Expiration must be between one hour and thirty days from now.',
    );
    await reserveInvitation(client, current, job.companyId);
    const invitation = await client.invitation.create({
      data: {
        jobId: job.id,
        candidateId: candidate.userId,
        recruiterId: current.id,
        message: input.message,
        expiresAt,
        emailStatus: candidate.invitationEmailEnabled ? 'QUEUED' : 'NOT_REQUESTED',
      },
    });
    await client.auditLog.create({
      data: { actorId: current.id, action: 'CANDIDATE_INVITATION_SENT', resourceId: invitation.id },
    });
    await notifyInvitation(client, invitation, job);
    return invitation;
  });
}
export async function changeInvitation(current: Actor, id: string, action: 'cancel' | 'resend') {
  return transaction(async (client) => {
    const invitation = await client.invitation.findUnique({
      where: { id },
      include: { job: true, application: { select: { id: true } } },
    });
    assert(invitation, 404, 'NOT_FOUND', 'Invitation not found.');
    await applicationJobAccess(current, invitation.job, true, client);
    if (action === 'cancel') {
      assert(
        invitation.status === 'PENDING' &&
          invitation.expiresAt > new Date() &&
          !invitation.application,
        409,
        'INVITATION_UNAVAILABLE',
        'Only pending unconverted invitations can be cancelled.',
      );
      const result = await client.invitation.update({
        where: { id },
        data: { status: 'CANCELLED', emailStatus: 'CANCELLED' },
      });
      await notify(client, invitation.candidateId, 'invitation:cancelled', { invitationId: id });
      await emitCompanyEvent(client, invitation.job.companyId, 'invitation:cancelled', {
        invitationId: id,
      });
      return result;
    }
    const job = await discoveryJob(current, invitation.jobId, client);
    const candidate = await client.candidateProfile.findFirst({
      where: {
        userId: invitation.candidateId,
        ...discoverableCandidateWhere(job.companyId),
        invitationsEnabled: true,
      },
    });
    assert(candidate, 404, 'PROFILE_UNAVAILABLE', 'Candidate invitations are unavailable.');
    assert(
      ['PENDING', 'EXPIRED'].includes(invitation.status) && !invitation.application,
      409,
      'INVITATION_UNAVAILABLE',
      'Declined, accepted, cancelled or converted invitations cannot be resent.',
    );
    assert(
      invitation.sentCount < 3 &&
        invitation.lastSentAt.getTime() <= Date.now() - env.INVITATION_RESEND_HOURS * 3600000,
      429,
      'RESEND_COOLDOWN',
      `Wait ${env.INVITATION_RESEND_HOURS} hours between sends; at most three sends are permitted.`,
    );
    await reserveInvitation(client, current, job.companyId);
    const updated = await client.invitation.update({
      where: { id },
      data: {
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 14 * 86400000),
        lastSentAt: new Date(),
        sentCount: { increment: 1 },
        emailStatus: candidate.invitationEmailEnabled ? 'QUEUED' : 'NOT_REQUESTED',
      },
    });
    await client.auditLog.create({
      data: { actorId: current.id, action: 'CANDIDATE_INVITATION_SENT', resourceId: id },
    });
    await notifyInvitation(client, updated, job);
    return updated;
  });
}

// 2. Historical invitations stay auditable; private profiles are masked in tracking.
export async function listInvitations(current: Actor, q: z.infer<typeof invitationQuery>) {
  await discoveryCompany(current, q.companyId);
  // Owners/managers oversee invitations; assigned recruiters see their vacancies.
  const membership = await database.companyMembership.findUniqueOrThrow({
    where: { userId_companyId: { userId: current.id, companyId: q.companyId } },
  });
  const allowedJob = {
    companyId: q.companyId,
    ...(!['OWNER', 'HIRING_MANAGER'].includes(membership.role) ? { recruiterId: current.id } : {}),
  };
  const base = { job: allowedJob, ...(q.jobId ? { jobId: q.jobId } : {}) };
  const where = {
    ...base,
    ...(q.status
      ? q.status === 'EXPIRED'
        ? { OR: [{ status: 'EXPIRED' }, { status: 'PENDING', expiresAt: { lte: new Date() } }] }
        : { status: q.status, ...(q.status === 'PENDING' ? { expiresAt: { gt: new Date() } } : {}) }
      : {}),
    ...(q.search
      ? {
          OR: [
            { job: { ...allowedJob, title: { contains: q.search, mode: 'insensitive' as const } } },
            {
              candidate: {
                candidate: { ...discoverableCandidateWhere(q.companyId) },
                name: { contains: q.search, mode: 'insensitive' as const },
              },
            },
          ],
        }
      : {}),
    ...(q.from || q.to
      ? {
          createdAt: {
            gte: q.from ? new Date(q.from) : undefined,
            lt: q.to ? new Date(new Date(q.to).getTime() + 86400000) : undefined,
          },
        }
      : {}),
  };
  const total = await database.invitation.count({ where });
  const page = Math.min(q.page, Math.max(1, Math.ceil(total / q.limit)));
  const [rows, groups, converted] = await Promise.all([
    database.invitation.findMany({
      where,
      include: {
        job: { select: { title: true } },
        candidate: {
          select: {
            name: true,
            candidate: {
              select: {
                visibility: true,
                openToWork: true,
                blockedCompanies: {
                  where: { companyId: q.companyId },
                  select: { companyId: true },
                },
                user: { select: { deletedAt: true, suspendedAt: true, emailVerifiedAt: true } },
              },
            },
          },
        },
        application: { select: { id: true, status: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: q.limit,
      skip: (page - 1) * q.limit,
    }),
    database.invitation.groupBy({ where: base, by: ['status'], _count: true }),
    database.application.count({
      where: { invitation: { job: allowedJob, ...(q.jobId ? { jobId: q.jobId } : {}) } },
    }),
  ]);
  return {
    items: rows.map((row) => {
      const p = row.candidate.candidate;
      const visible =
        p?.visibility === 'VERIFIED_RECRUITERS' &&
        p.openToWork &&
        !p.blockedCompanies.length &&
        !p.user.deletedAt &&
        !p.user.suspendedAt &&
        p.user.emailVerifiedAt;
      return {
        id: row.id,
        candidateName: visible ? row.candidate.name : 'Profile unavailable',
        jobId: row.jobId,
        jobTitle: row.job.title,
        message: row.message,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        status: row.status === 'PENDING' && row.expiresAt <= new Date() ? 'EXPIRED' : row.status,
        emailStatus: row.emailStatus,
        sentCount: row.sentCount,
        application: row.application,
        canCancel: row.status === 'PENDING' && row.expiresAt > new Date() && !row.application,
        canResend: Boolean(
          visible &&
          ['PENDING', 'EXPIRED'].includes(row.status) &&
          row.sentCount < 3 &&
          row.lastSentAt.getTime() <= Date.now() - env.INVITATION_RESEND_HOURS * 3600000 &&
          !row.application,
        ),
      };
    }),
    statistics: {
      total: groups.reduce((n, g) => n + g._count, 0),
      counts: Object.fromEntries(groups.map((g) => [g.status, g._count])),
      applicationsReceived: converted,
    },
    pagination: {
      page,
      limit: q.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / q.limit)),
    },
  };
}
