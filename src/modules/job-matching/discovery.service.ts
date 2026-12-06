import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { database } from '../../config/database.js';
import { env } from '../../config/env.js';
import { assert } from '../../utils/errors.js';
import type { Actor } from '../../types/express.js';
import { configuredMatchingVersion } from './matching-config.js';
import { discoveryCompany, discoveryJob, discoverableCandidateWhere } from './discovery-policy.js';
import { discoveryInclude, projectDiscovery } from './discovery-projection.js';
import { discoveryQuery } from './discovery.schema.js';

// 1. Statistics distinguish unique people, invitation records and attributed applications.
export async function matchingStatistics(jobIds: string[]) {
  if (!jobIds.length)
    return {
      matchedCandidates: 0,
      highMatches: 0,
      newMatchesThisMonth: 0,
      invitedCandidates: 0,
      invitationRecords: 0,
      applicationsReceived: 0,
    };
  const ids = Prisma.join(jobIds.map((id) => Prisma.sql`${id}::uuid`));
  const [matches, invitations] = await Promise.all([
    database.$queryRaw<{ matched: bigint; high: bigint; new: bigint }[]>(
      Prisma.sql`SELECT COUNT(DISTINCT m."candidateId") AS matched,COUNT(DISTINCT m."candidateId") FILTER(WHERE m.score>=${env.MATCH_HIGH_THRESHOLD}) AS high,COUNT(DISTINCT m."candidateId") FILTER(WHERE m."createdAt">=date_trunc('month',CURRENT_TIMESTAMP AT TIME ZONE 'UTC')) AS new FROM "Match" m JOIN "Job" j ON j.id=m."jobId" JOIN "CandidateProfile" c ON c."userId"=m."candidateId" JOIN "User" u ON u.id=c."userId" WHERE j.id IN (${ids}) AND m.version=${configuredMatchingVersion} AND m."candidateRevision"=c."updatedAt" AND m."jobRevision"=j."updatedAt" AND m.score IS NOT NULL AND c.visibility='VERIFIED_RECRUITERS' AND c."openToWork"=true AND u."deletedAt" IS NULL AND u."suspendedAt" IS NULL AND u."emailVerifiedAt" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "CandidateCompanyBlock" b WHERE b."candidateId"=c."userId" AND b."companyId"=j."companyId")`,
    ),
    database.$queryRaw<{ people: bigint; records: bigint; conversions: bigint }[]>(
      Prisma.sql`SELECT COUNT(DISTINCT i."candidateId") AS people,COUNT(DISTINCT i.id) AS records,COUNT(DISTINCT a.id) AS conversions FROM "Invitation" i LEFT JOIN "Application" a ON a."invitationId"=i.id WHERE i."jobId" IN (${ids})`,
    ),
  ]);
  return {
    matchedCandidates: Number(matches[0].matched),
    highMatches: Number(matches[0].high),
    newMatchesThisMonth: Number(matches[0].new),
    invitedCandidates: Number(invitations[0].people),
    invitationRecords: Number(invitations[0].records),
    applicationsReceived: Number(invitations[0].conversions),
  };
}

export async function listDiscovery(current: Actor, q: z.infer<typeof discoveryQuery>) {
  const { member, subscription } = await discoveryCompany(current, q.companyId);
  const jobs = await database.job.findMany({
    where: {
      companyId: q.companyId,
      status: 'PUBLISHED',
      deadline: { gt: new Date() },
      ...(!['OWNER', 'HIRING_MANAGER'].includes(member.role) ? { recruiterId: current.id } : {}),
    },
    select: { id: true },
  });
  if (q.jobId) await discoveryJob(current, q.jobId);
  assert(
    !q.jobId || jobs.some((j) => j.id === q.jobId),
    404,
    'NOT_FOUND',
    'Vacancy not found in this workspace.',
  );
  const statistics = await matchingStatistics(q.jobId ? [q.jobId] : jobs.map((j) => j.id));
  const period = new Date().toISOString().slice(0, 7);
  const usage = await database.companyUsageCounter.findMany({
    where: { companyId: q.companyId, period },
  });
  const context = {
    scope: q.jobId ? 'VACANCY' : 'COMPANY',
    highThreshold: env.MATCH_HIGH_THRESHOLD,
    activeJobs: jobs.length,
    plan: subscription.plan.name,
    aiLimit: subscription.plan.aiMonthlyLimit,
    aiUsed: usage.find((u) => u.metric === 'AI')?.count ?? 0,
    invitationLimit: subscription.plan.invitationMonthlyLimit,
    invitationUsed: usage.find((u) => u.metric === 'INVITATION')?.count ?? 0,
    resetAt: new Date(
      Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1),
    ).toISOString(),
  };
  if (!q.jobId)
    return {
      job: null,
      items: [],
      statistics,
      context,
      matchingStatus: null,
      pagination: { page: 1, limit: q.limit, total: 0, totalPages: 1 },
    };
  const job = await discoveryJob(current, q.jobId);
  const freshIds = await database.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT m.id FROM "Match" m JOIN "CandidateProfile" c ON c."userId"=m."candidateId" JOIN "Job" j ON j.id=m."jobId" WHERE m."jobId"=${q.jobId}::uuid AND m.version=${configuredMatchingVersion} AND m."candidateRevision"=c."updatedAt" AND m."jobRevision"=j."updatedAt"`,
  );
  const ids = freshIds.map((r) => r.id);
  const filters: Prisma.MatchWhereInput[] = [
    { jobId: q.jobId, candidate: discoverableCandidateWhere(q.companyId) },
  ];
  const scored: Prisma.MatchWhereInput = {
    id: { in: ids },
    score: { gte: q.minimumScore, lte: q.maximumScore },
  };
  if (q.analysis === 'CURRENT') filters.push({ id: { in: ids }, score: { not: null } });
  else if (q.analysis === 'OUTDATED') filters.push({ id: { notIn: ids } });
  else if (q.analysis === 'UNAVAILABLE') filters.push({ id: { in: ids }, score: null });
  if (q.includeUnscored === 'true')
    filters.push({ OR: [scored, { id: { notIn: ids } }, { score: null }] });
  else filters.push(scored);
  if (q.search)
    filters.push({
      OR: [
        { candidate: { user: { name: { contains: q.search, mode: 'insensitive' } } } },
        { candidate: { headline: { contains: q.search, mode: 'insensitive' } } },
        {
          candidate: {
            skills: { some: { skill: { name: { contains: q.search, mode: 'insensitive' } } } },
          },
        },
      ],
    });
  if (q.minimumExperience !== undefined || q.maximumExperience !== undefined)
    filters.push({
      candidate: { experienceYears: { gte: q.minimumExperience, lte: q.maximumExperience } },
    });
  for (const [value, requirement] of [
    [q.requiredSkills, 'REQUIRED'],
    [q.preferredSkills, 'PREFERRED'],
  ] as const) {
    if (!value) continue;
    const chosen = value.split(',').map((id) => zUuid(id));
    assert(
      chosen.length <= 30 &&
        chosen.every((id) =>
          job.skills.some((s) => s.skillId === id && s.requirement === requirement),
        ),
      422,
      'INVALID_SKILLS',
      'Select skills from the selected vacancy.',
    );
    if (q.skillMode === 'all')
      for (const id of chosen) filters.push({ candidate: { skills: { some: { skillId: id } } } });
    else filters.push({ candidate: { skills: { some: { skillId: { in: chosen } } } } });
  }
  if (q.availability) filters.push({ candidate: { availability: q.availability } });
  if (q.workMode) filters.push({ candidate: { workModes: { has: q.workMode } } });
  if (q.employmentType) filters.push({ candidate: { employmentTypes: { has: q.employmentType } } });
  if (q.country)
    filters.push({
      candidate: { OR: [{ country: q.country }, { authorizedCountries: { has: q.country } }] },
    });
  if (q.timezone) filters.push({ candidate: { timezone: q.timezone } });
  if (q.portfolio) {
    const rows = await database.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT m.id FROM "Match" m JOIN "CandidateProfile" c ON c."userId"=m."candidateId" WHERE m."jobId"=${q.jobId}::uuid AND jsonb_path_exists(c.projects,'$[*].url')=${q.portfolio === 'yes'}`,
    );
    filters.push({ id: { in: rows.map((r) => r.id) } });
  }
  if (q.invitationStatus) {
    const invitations = await database.invitation.findMany({
      where: {
        jobId: job.id,
        ...(q.invitationStatus === 'EXPIRED'
          ? { OR: [{ status: 'EXPIRED' }, { status: 'PENDING', expiresAt: { lte: new Date() } }] }
          : q.invitationStatus === 'NONE'
            ? {}
            : {
                status: q.invitationStatus,
                ...(q.invitationStatus === 'PENDING' ? { expiresAt: { gt: new Date() } } : {}),
              }),
      },
      select: { candidateId: true },
    });
    filters.push({
      candidateId:
        q.invitationStatus === 'NONE'
          ? { notIn: invitations.map((i) => i.candidateId) }
          : { in: invitations.map((i) => i.candidateId) },
    });
  }
  if (q.applicationStatus) {
    const applications = await database.application.findMany({
      where: {
        jobId: job.id,
        ...(!['NONE', 'EXISTS'].includes(q.applicationStatus)
          ? { status: q.applicationStatus as Prisma.EnumApplicationStatusFilter }
          : {}),
      },
      select: { candidateId: true },
    });
    filters.push({
      candidateId:
        q.applicationStatus === 'NONE'
          ? { notIn: applications.map((a) => a.candidateId) }
          : { in: applications.map((a) => a.candidateId) },
    });
  }
  const where: Prisma.MatchWhereInput = { AND: filters };
  const total = await database.match.count({ where });
  const page = Math.min(q.page, Math.max(1, Math.ceil(total / q.limit)));
  const order: Prisma.MatchOrderByWithRelationInput =
    q.sort === 'experience'
      ? { candidate: { experienceYears: { sort: 'desc', nulls: 'last' } } }
      : q.sort === 'name'
        ? { candidate: { user: { name: 'asc' } } }
        : q.sort === 'recent'
          ? { updatedAt: 'desc' }
          : { score: { sort: q.sort === 'score_asc' ? 'asc' : 'desc', nulls: 'last' } };
  const rows = await database.match.findMany({
    where,
    include: discoveryInclude,
    orderBy: [order, { id: 'asc' }],
    take: q.limit,
    skip: (page - 1) * q.limit,
  });
  const candidates = rows.map((r) => r.candidateId);
  const [invitations, applications] = await Promise.all([
    database.invitation.findMany({
      where: { jobId: job.id, candidateId: { in: candidates } },
      select: { id: true, candidateId: true, status: true, expiresAt: true },
    }),
    database.application.findMany({
      where: { jobId: job.id, candidateId: { in: candidates } },
      select: { id: true, candidateId: true, status: true, conversation: { select: { id: true } } },
    }),
  ]);
  const staleCount = await database.match.count({
    where: {
      jobId: job.id,
      candidate: discoverableCandidateWhere(q.companyId),
      id: { notIn: ids },
    },
  });
  return {
    job: {
      id: job.id,
      title: job.title,
      minimumExperience: job.minimumExperience,
      skills: job.skills.map((s) => ({
        id: s.skillId,
        name: s.skill.name,
        requirement: s.requirement,
      })),
    },
    statistics,
    context,
    matchingStatus: {
      status: job.matchingTask?.status ?? 'NOT_ANALYZED',
      lastCalculatedAt: job.matchingTask?.completedAt,
      isStale: staleCount > 0,
      staleCount,
      error: job.matchingTask?.error,
      poolLimit: 500,
    },
    items: rows.map((row) =>
      projectDiscovery(
        row,
        invitations.find((i) => i.candidateId === row.candidateId),
        applications.find((a) => a.candidateId === row.candidateId),
      ),
    ),
    pagination: {
      page,
      limit: q.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / q.limit)),
    },
  };
}
function zUuid(value: string) {
  assert(
    /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value),
    422,
    'INVALID_SKILL',
    'Use a valid skill identifier.',
  );
  return value;
}
export async function legacyDiscoverCandidates(
  current: Actor,
  jobId: string,
  page: number,
  limit: number,
) {
  const job = await discoveryJob(current, jobId);
  const result = await listDiscovery(
    current,
    discoveryQuery.parse({
      companyId: job.companyId,
      jobId,
      page,
      limit: [5, 10, 20, 50].includes(limit) ? limit : 10,
    }),
  );
  return { rows: result.items, total: result.pagination.total, poolLimit: 500 };
}
