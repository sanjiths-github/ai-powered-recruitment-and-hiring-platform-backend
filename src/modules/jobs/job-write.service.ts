// ======================================================
// 1. Transactional draft persistence and publication policy
// ======================================================
import { randomUUID } from 'node:crypto';
import { Prisma, type JobStatus } from '@prisma/client';
import type { z } from 'zod';
import { database, transaction, type Transaction } from '../../config/database.js';
import { companyAccess, verifiedRecruiter } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';
import { slugify } from '../../utils/http.js';
import type { Actor } from '../../types/express.js';
import { resolveSkills } from '../skills/skills.service.js';
import { emitCompanyEvent, profileDetails } from '../companies/company-profile.service.js';
import { jobInclude } from './job.repository.js';
import { jobSchema, jobFields, type draftJobSchema } from './job.schema.js';
import { jobDetailsSchema } from './job-details.schema.js';
import { jobTransitions } from './job-policy.js';
import { notify } from '../../infrastructure/queue/events.js';

export async function queueMatching(
  client: Transaction,
  jobId: string,
  requestedBy: string,
  force = false,
) {
  const running = await client.jobMatchingTask.findUnique({ where: { jobId } });
  const current = await client.job.findUniqueOrThrow({
    where: { id: jobId },
    select: { updatedAt: true },
  });
  // Repeated clicks reuse current queued work. A newer job revision still fences old work.
  if (
    !force &&
    running &&
    ['PENDING', 'RUNNING'].includes(running.status) &&
    running.updatedAt >= current.updatedAt
  )
    return running;
  const task = await client.jobMatchingTask.upsert({
    where: { jobId },
    create: { jobId, requestedBy },
    update: {
      requestedBy,
      status: 'PENDING',
      revision: { increment: 1 },
      lockToken: null,
      lockedUntil: null,
      error: null,
    },
  });
  const job = await client.job.findUniqueOrThrow({
    where: { id: jobId },
    select: { companyId: true },
  });
  await emitCompanyEvent(client, job.companyId, 'match:queued', { jobId });
  return task;
}

export async function saveJob(
  current: Actor,
  input: z.infer<typeof draftJobSchema>,
  id?: string,
  draft = false,
  createIfMissing = false,
) {
  return transaction(async (client) => {
    const member = await companyAccess(current, input.companyId, true, client);
    const existing = id ? await client.job.findUnique({ where: { id } }) : null;
    if (id) {
      assert(
        existing ? existing.companyId === input.companyId : createIfMissing && draft,
        404,
        'NOT_FOUND',
        'Job not found.',
      );
      if (existing)
        assert(
          existing.recruiterId === current.id || ['OWNER', 'HIRING_MANAGER'].includes(member.role),
          403,
          'FORBIDDEN',
          'Only the assigned recruiter or an administrator can edit this job.',
        );
      if (existing)
        assert(
          ['DRAFT', 'PAUSED'].includes(existing.status),
          409,
          'INVALID_STATE',
          'Pause this job before editing.',
        );
    }
    assert(
      await client.category.findFirst({ where: { id: input.categoryId, active: true } }),
      422,
      'UNKNOWN_CATEGORY',
      'Choose an active category.',
    );
    const required = await resolveSkills(input.requiredSkills, client),
      preferred = await resolveSkills(input.preferredSkills, client);
    assert(
      !required.some((a) => preferred.some((b) => a.id === b.id)),
      422,
      'DUPLICATE_SKILL',
      'A skill cannot be both required and preferred.',
    );
    const company = profileDetails(member.company);
    assert(
      !input.details?.officeId || company.locations?.some((l) => l.id === input.details!.officeId),
      422,
      'INVALID_OFFICE',
      'Choose an office from this company.',
    );
    assert(
      (input.details?.benefitIds ?? []).every((benefit) => company.benefits?.ids.includes(benefit)),
      422,
      'UNCONFIRMED_BENEFIT',
      'Select only benefits confirmed in the company profile.',
    );
    const {
      requiredSkills: _required,
      preferredSkills: _preferred,
      details: providedDetails,
      deadline,
      ...fields
    } = input;
    const previousDetails = (existing?.details ?? {}) as Record<string, Prisma.JsonValue>;
    const details = JSON.parse(
      JSON.stringify({
        ...previousDetails,
        ...providedDetails,
        applicationDeadlineUnset: !deadline,
      }),
    );
    const skills = [
      ...required.map((s) => ({ skillId: s.id, requirement: 'REQUIRED' as const })),
      ...preferred.map((s) => ({ skillId: s.id, requirement: 'PREFERRED' as const })),
    ];
    if (existing) await client.jobSkill.deleteMany({ where: { jobId: existing.id } });
    const data = {
      ...fields,
      lastUpdatedById: current.id,
      deadline: deadline ?? new Date(0),
      details,
      skills: { create: skills },
    };
    const saved = existing
      ? await client.job.update({ where: { id: existing.id }, data, include: jobInclude })
      : await client.job.create({
          data: {
            ...data,
            id,
            recruiterId: current.id,
            createdById: current.id,
            slug: `${slugify(input.title)}-${randomUUID().slice(0, 8)}`,
          },
          include: jobInclude,
        });
    if (!existing)
      await client.jobStatusHistory.create({
        data: { jobId: saved.id, actorId: current.id, toStatus: 'DRAFT' },
      });
    await client.auditLog.create({
      data: {
        actorId: current.id,
        action: existing ? 'JOB_UPDATED' : 'JOB_CREATED',
        resourceId: saved.id,
      },
    });
    await emitCompanyEvent(client, input.companyId, existing ? 'job:updated' : 'job:created', {
      jobId: saved.id,
    });
    return saved;
  });
}

// 2. Publication validates the complete stored vacancy, not just the submitted status.
export async function changeJobStatus(current: Actor, id: string, status: JobStatus) {
  return transaction(async (client) => {
    const job = await client.job.findUnique({ where: { id }, include: { skills: true } });
    assert(job, 404, 'NOT_FOUND', 'Job not found.');
    const member = await companyAccess(current, job.companyId, true, client);
    assert(
      job.recruiterId === current.id || ['OWNER', 'HIRING_MANAGER'].includes(member.role),
      403,
      'FORBIDDEN',
      'Only the assigned recruiter or an administrator can manage this job.',
    );
    assert(
      jobTransitions[job.status]?.includes(status),
      409,
      'INVALID_TRANSITION',
      'Invalid job status transition.',
    );
    if (status === 'PUBLISHED') {
      await verifiedRecruiter(current, job.companyId, client);
      const details = jobDetailsSchema.parse(
        Object.fromEntries(
          Object.entries(job.details as object).filter(([key]) => key in jobDetailsSchema.shape),
        ),
      );
      const fields = Object.fromEntries(
        Object.keys(jobFields.shape).map((key) => [
          key,
          (job as unknown as Record<string, unknown>)[key],
        ]),
      );
      jobSchema.parse({
        ...fields,
        details,
        deadline: job.deadline.toISOString(),
        requiredSkills: job.skills
          .filter((s) => s.requirement === 'REQUIRED')
          .map((s) => s.skillId),
        preferredSkills: job.skills
          .filter((s) => s.requirement === 'PREFERRED')
          .map((s) => s.skillId),
      });
      assert(
        job.deadline > new Date(),
        409,
        'JOB_EXPIRED',
        'Set a future application deadline before publication.',
      );
      assert(
        job.workMode === 'REMOTE' ||
          Boolean(
            details.officeId &&
            profileDetails(member.company).locations?.some((l) => l.id === details.officeId),
          ),
        422,
        'OFFICE_REQUIRED',
        'Select a company office for a hybrid or on-site job.',
      );
      const subscription = await client.subscription.findFirst({
        where: { companyId: job.companyId, active: true },
        include: { plan: true },
      });
      assert(
        subscription,
        403,
        'SUBSCRIPTION_REQUIRED',
        'An active company subscription is required.',
      );
      const active = await client.job.count({
        where: {
          companyId: job.companyId,
          status: 'PUBLISHED',
          deadline: { gt: new Date() },
          company: { verification: 'VERIFIED' },
        },
      });
      assert(
        subscription.plan.jobLimit < 0 || active < subscription.plan.jobLimit,
        403,
        'JOB_LIMIT',
        'Company active job allowance reached.',
      );
    }
    const updated = await client.job.update({
      where: { id },
      data: {
        status,
        lastUpdatedById: current.id,
        ...(status === 'PUBLISHED' && !job.publishedById && !job.publishedAt
          ? { publishedById: current.id }
          : {}),
        publishedAt: status === 'PUBLISHED' && !job.publishedAt ? new Date() : undefined,
      },
    });
    await client.jobStatusHistory.create({
      data: { jobId: id, actorId: current.id, fromStatus: job.status, toStatus: status },
    });
    await client.auditLog.create({
      data: { actorId: current.id, action: `JOB_${status}`, resourceId: id },
    });
    if (status === 'PUBLISHED') {
      await queueMatching(client, id, current.id);
      if (!job.publishedAt) {
        const followers = await client.companyFollower.findMany({
          where: { companyId: job.companyId, user: { deletedAt: null, suspendedAt: null } },
        });
        for (const follower of followers)
          await notify(client, follower.userId, 'job:updated', {
            jobId: id,
            companyId: job.companyId,
          });
      }
    } else
      await client.jobMatchingTask.updateMany({
        where: { jobId: id, status: { in: ['PENDING', 'RUNNING'] } },
        data: {
          status: 'FAILED',
          error: 'JOB_NOT_ACTIVE',
          revision: { increment: 1 },
          lockToken: null,
          lockedUntil: null,
        },
      });
    await emitCompanyEvent(client, job.companyId, 'job:status-updated', { jobId: id });
    await emitCompanyEvent(client, job.companyId, 'subscription:usage-updated');
    return updated;
  });
}

// 3. Duplication copies vacancy requirements only, with a new identifier and deadline review.
export async function duplicateJob(current: Actor, id: string) {
  const job = await database.job.findUnique({ where: { id }, include: jobInclude });
  assert(job, 404, 'NOT_FOUND', 'Job not found.');
  await companyAccess(current, job.companyId, true);
  const fields = Object.fromEntries(
    Object.keys(jobFields.shape).map((key) => [
      key,
      (job as unknown as Record<string, unknown>)[key],
    ]),
  );
  const { draftJobSchema } = await import('./job.schema.js');
  const input = draftJobSchema.parse({
    ...fields,
    title: `${job.title.slice(0, 170)} (copy)`,
    deadline: undefined,
    details: jobDetailsSchema.parse(
      Object.fromEntries(
        Object.entries(job.details as object).filter(([key]) => key in jobDetailsSchema.shape),
      ),
    ),
    requiredSkills: job.skills.filter((s) => s.requirement === 'REQUIRED').map((s) => s.skillId),
    preferredSkills: job.skills.filter((s) => s.requirement === 'PREFERRED').map((s) => s.skillId),
    screeningQuestions: (job.screeningQuestions as { id: string }[]).map((q) => ({
      ...q,
      id: randomUUID(),
    })),
  });
  return saveJob(current, input, undefined, true);
}
