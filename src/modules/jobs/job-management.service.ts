// ======================================================
// 1. Company-authorized, paginated management queries
// ======================================================
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { database } from '../../config/database.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';
import type { Actor } from '../../types/express.js';
import { paginationSchema, pagination } from '../../utils/http.js';
import { jobInclude } from './job.repository.js';
import { jobTransitions, discoverableMatchWhere } from './job-policy.js';
export const managementQuery = paginationSchema
  .extend({
    companyId: z.string().uuid(),
    forDiscovery: z.enum(['true']).optional(),
    q: z.string().max(200).optional(),
    status: z
      .enum([
        'DRAFT',
        'PENDING_REVIEW',
        'PUBLISHED',
        'PAUSED',
        'CLOSED',
        'EXPIRED',
        'REJECTED',
        'ARCHIVED',
      ])
      .optional(),
    categoryId: z.string().uuid().optional(),
    workMode: z.enum(['REMOTE', 'HYBRID', 'ONSITE']).optional(),
    employmentType: z.string().max(50).optional(),
    experienceLevel: z.string().max(30).optional(),
    officeId: z.string().uuid().optional(),
    country: z.string().length(2).toUpperCase().optional(),
    currency: z.string().length(3).toUpperCase().optional(),
    salaryPeriod: z.string().max(30).optional(),
    salaryMin: z.coerce.number().nonnegative().optional(),
    salaryMax: z.coerce.number().nonnegative().optional(),
    requiredSkills: z.string().max(4000).optional(),
    preferredSkills: z.string().max(4000).optional(),
    skillMatch: z.enum(['any', 'all']).default('any'),
    publishedAfter: z.iso.date().optional(),
    deadlineBefore: z.iso.date().optional(),
    minApplications: z.coerce.number().int().nonnegative().optional(),
    maxApplications: z.coerce.number().int().nonnegative().optional(),
    recruiterId: z.string().uuid().optional(),
    ownership: z.enum(['all', 'posted-by-me', 'assigned-to-me', 'others']).default('all'),
    sort: z
      .enum([
        'latest',
        'oldest',
        'updated',
        'created',
        'title-asc',
        'title-desc',
        'applicants-desc',
        'applicants-asc',
        'deadline',
      ])
      .default('latest'),
  })
  .refine(
    (q) =>
      (q.salaryMin === undefined && q.salaryMax === undefined) ||
      Boolean(q.currency && q.salaryPeriod),
    'Salary filtering requires currency and payment period.',
  )
  .refine(
    (q) => q.salaryMin === undefined || q.salaryMax === undefined || q.salaryMax >= q.salaryMin,
    'Maximum salary filter must be at least minimum salary.',
  )
  .refine(
    (q) =>
      q.minApplications === undefined ||
      q.maxApplications === undefined ||
      q.maxApplications >= q.minApplications,
    'Maximum applicants filter must be at least minimum applicants.',
  );
const include = {
  ...jobInclude,
  _count: { select: { applications: true, matches: { where: discoverableMatchWhere } } },
  matchingTask: true,
} satisfies Prisma.JobInclude;
const expired = (now: Date): Prisma.JobWhereInput => ({
  OR: [{ status: 'EXPIRED' }, { status: { in: ['PUBLISHED', 'PAUSED'] }, deadline: { lte: now } }],
});
export function effectiveStatus(job: {
  status: string;
  deadline: Date;
  company?: { verification: string };
}) {
  return ['PUBLISHED', 'PAUSED'].includes(job.status) && job.deadline <= new Date()
    ? 'EXPIRED'
    : job.status === 'PUBLISHED' && job.company && job.company.verification !== 'VERIFIED'
      ? 'PUBLISHED_RESTRICTED'
      : job.status;
}

export async function publishingContext(current: Actor, companyId: string) {
  const member = await companyAccess(current, companyId);
  const now = new Date(),
    period = now.toISOString().slice(0, 7);
  const [profile, subscription, active, usage] = await Promise.all([
    database.recruiterProfile.findUnique({ where: { userId: current.id } }),
    database.subscription.findFirst({
      where: { companyId, active: true },
      include: { plan: true },
    }),
    database.job.count({
      where: {
        companyId,
        status: 'PUBLISHED',
        deadline: { gt: now },
        company: { verification: 'VERIFIED' },
      },
    }),
    database.companyUsageCounter.findUnique({
      where: { companyId_metric_period: { companyId, metric: 'AI', period } },
    }),
  ]);
  const reasons: string[] = [];
  if (member.role === 'VIEWER') reasons.push('Your membership is read-only.');
  if (!current.emailVerified) reasons.push('Verify your email before publishing.');
  if (member.role === 'OWNER' && (!profile?.approved || !profile.designation || !profile.phone))
    reasons.push('Recruiter profile approval is required.');
  if (member.company.verification !== 'VERIFIED') reasons.push('Company verification is required.');
  if (!subscription) reasons.push('An active company subscription is required.');
  const limit = subscription?.plan.jobLimit ?? 0;
  if (limit >= 0 && active >= limit)
    reasons.push('The company active-job allowance has been reached.');
  return {
    canWrite: member.role !== 'VIEWER',
    canPublish: reasons.length === 0,
    reasons,
    role: member.role,
    companyVerification: member.company.verification,
    subscriptionActive: Boolean(subscription),
    planName: subscription?.plan.name ?? null,
    jobLimit: limit < 0 ? null : limit,
    activeJobs: active,
    remainingJobs: limit < 0 ? null : Math.max(0, limit - active),
    aiLimit: subscription?.plan.aiMonthlyLimit ?? 0,
    aiUsed: usage?.count ?? 0,
    resetAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
    policy:
      'Job allowance is the concurrent active-vacancy limit. Drafts, duplication and resume do not consume a separate publication credit.',
  };
}

export async function listManagedJobs(current: Actor, query: z.infer<typeof managementQuery>) {
  const member = await companyAccess(current, query.companyId);
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const base: Prisma.JobWhereInput = {
    companyId: query.companyId,
    categoryId: query.categoryId,
    workMode: query.workMode,
    employmentType: query.employmentType,
    recruiterId: query.recruiterId,
  };
  const conditions: Prisma.JobWhereInput[] = [];
  if (query.ownership === 'posted-by-me')
    conditions.push({
      OR: [{ publishedById: current.id }, { publishedById: null, createdById: current.id }],
    });
  if (query.ownership === 'assigned-to-me') conditions.push({ recruiterId: current.id });
  if (query.ownership === 'others')
    conditions.push({
      NOT: {
        OR: [{ publishedById: current.id }, { publishedById: null, createdById: current.id }],
      },
    });
  if (query.forDiscovery) {
    conditions.push(
      { status: 'PUBLISHED', deadline: { gt: now }, company: { verification: 'VERIFIED' } },
      ...(!['OWNER', 'HIRING_MANAGER'].includes(member.role) ? [{ recruiterId: current.id }] : []),
    );
  }
  if (query.q) {
    const q = query.q;
    conditions.push({
      OR: [
        { title: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { summary: { contains: q, mode: 'insensitive' } },
        { category: { name: { contains: q, mode: 'insensitive' } } },
        { employmentType: { contains: q, mode: 'insensitive' } },
        { workMode: { contains: q, mode: 'insensitive' } },
        { details: { path: ['department'], string_contains: q } },
        {
          skills: {
            some: {
              skill: {
                OR: [
                  { name: { contains: q, mode: 'insensitive' } },
                  { aliases: { some: { normalizedName: { contains: q.toLowerCase() } } } },
                ],
              },
            },
          },
        },
      ],
    });
    const locations = await database.company.findUniqueOrThrow({
      where: { id: query.companyId },
      select: { details: true },
    });
    const metadataMatches = await database.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "Job" WHERE "companyId"=${query.companyId}::uuid AND POSITION(LOWER(${q}) IN LOWER(COALESCE(details->>'department',''))) > 0`;
    if (metadataMatches.length)
      (
        conditions.find((condition) => condition.OR?.some((entry) => 'title' in entry))!
          .OR as Prisma.JobWhereInput[]
      ).push({
        id: { in: metadataMatches.map((row) => row.id) },
      });
    const officeIds = (
      (
        locations.details as {
          locations?: { id: string; name: string; city: string; country: string }[];
        }
      ).locations ?? []
    )
      .filter((l) => `${l.name} ${l.city} ${l.country}`.toLowerCase().includes(q.toLowerCase()))
      .map((l) => l.id);
    if (officeIds.length)
      (
        conditions.find((condition) => condition.OR?.some((entry) => 'title' in entry))!
          .OR as Prisma.JobWhereInput[]
      ).push(
        ...officeIds.map((officeId) => ({ details: { path: ['officeId'], equals: officeId } })),
      );
  }
  if (query.officeId) conditions.push({ details: { path: ['officeId'], equals: query.officeId } });
  if (query.experienceLevel)
    conditions.push({ details: { path: ['experienceLevel'], equals: query.experienceLevel } });
  if (query.country)
    conditions.push({ OR: [{ worldwide: true }, { eligibleCountries: { has: query.country } }] });
  if (query.currency) base.currency = query.currency;
  if (query.salaryPeriod) base.salaryPeriod = query.salaryPeriod;
  if (query.salaryMin !== undefined) base.salaryMax = { gte: query.salaryMin };
  if (query.salaryMax !== undefined) base.salaryMin = { lte: query.salaryMax };
  if (query.publishedAfter) base.publishedAt = { gte: new Date(query.publishedAfter) };
  if (query.deadlineBefore)
    base.deadline = { lte: new Date(`${query.deadlineBefore}T23:59:59.999Z`) };
  for (const [raw, requirement] of [
    [query.requiredSkills, 'REQUIRED'],
    [query.preferredSkills, 'PREFERRED'],
  ] as const) {
    if (raw) {
      const ids = z.array(z.string().uuid()).max(50).parse(raw.split(','));
      if (query.skillMatch === 'all')
        conditions.push(...ids.map((skillId) => ({ skills: { some: { skillId, requirement } } })));
      else conditions.push({ skills: { some: { skillId: { in: ids }, requirement } } });
    }
  }
  if (query.minApplications !== undefined || query.maxApplications !== undefined) {
    const counts = await database.application.groupBy({
      by: ['jobId'],
      where: { job: { companyId: query.companyId } },
      _count: true,
    });
    if (query.minApplications)
      conditions.push({
        id: { in: counts.filter((r) => r._count >= query.minApplications!).map((r) => r.jobId) },
      });
    if (query.maxApplications !== undefined)
      conditions.push({
        id: { notIn: counts.filter((r) => r._count > query.maxApplications!).map((r) => r.jobId) },
      });
  }
  base.AND = conditions;
  const scopes: Record<string, Prisma.JobWhereInput> = {
    all: {},
    active: { status: 'PUBLISHED', deadline: { gt: now }, company: { verification: 'VERIFIED' } },
    paused: { status: 'PAUSED', deadline: { gt: now } },
    closed: { status: 'CLOSED' },
    draft: { status: 'DRAFT' },
  };
  const countPairs = await Promise.all(
    Object.entries(scopes).map(
      async ([key, where]) =>
        [key, await database.job.count({ where: { AND: [base, where] } })] as const,
    ),
  );
  const where: Prisma.JobWhereInput = {
    AND: [
      base,
      ...(query.status
        ? [
            query.status === 'EXPIRED'
              ? expired(now)
              : query.status === 'PUBLISHED'
                ? scopes.active
                : query.status === 'PAUSED'
                  ? scopes.paused
                  : { status: query.status },
          ]
        : []),
    ],
  };
  const orders: Record<string, Prisma.JobOrderByWithRelationInput> = {
    latest: { publishedAt: { sort: 'desc', nulls: 'last' } },
    oldest: { publishedAt: { sort: 'asc', nulls: 'last' } },
    updated: { updatedAt: 'desc' },
    created: { createdAt: 'desc' },
    'title-asc': { title: 'asc' },
    'title-desc': { title: 'desc' },
    'applicants-desc': { applications: { _count: 'desc' } },
    'applicants-asc': { applications: { _count: 'asc' } },
    deadline: { deadline: 'asc' },
  };
  const total = await database.job.count({ where });
  const page = Math.max(1, Math.min(query.page, Math.max(1, Math.ceil(total / query.limit))));
  const [rows, groups, jobsThisMonth, activeTotal] = await Promise.all([
    database.job.findMany({
      where,
      include,
      orderBy: [orders[query.sort], { createdAt: 'desc' }, { id: 'asc' }],
      take: query.limit,
      skip: (page - 1) * query.limit,
    }),
    database.job.groupBy({ by: ['status'], where: { companyId: query.companyId }, _count: true }),
    database.job.count({ where: { companyId: query.companyId, createdAt: { gte: month } } }),
    database.job.count({ where: { companyId: query.companyId, ...scopes.active } }),
  ]);
  const count = (status: string) => groups.find((g) => g.status === status)?._count ?? 0;
  return {
    items: rows.map((job) => ({
      ...job,
      effectiveStatus: effectiveStatus(job),
      matchCount:
        job.status === 'PUBLISHED' &&
        job.deadline > now &&
        member.company.verification === 'VERIFIED'
          ? job._count.matches
          : 0,
      availableActions:
        member.role === 'VIEWER' ||
        (job.recruiterId !== current.id && !['OWNER', 'HIRING_MANAGER'].includes(member.role))
          ? []
          : (jobTransitions[job.status] ?? []),
    })),
    counts: Object.fromEntries(countPairs),
    statistics: {
      total: groups.reduce((sum, g) => sum + g._count, 0),
      active: activeTotal,
      paused: await database.job.count({ where: { companyId: query.companyId, ...scopes.paused } }),
      closed: count('CLOSED'),
      jobsThisMonth,
      includesArchived: true,
    },
    pagination: pagination(page, query.limit, total),
  };
}

export async function managedJob(current: Actor, id: string) {
  const job = await database.job.findUnique({
    where: { id },
    include: { ...include, statusHistory: { orderBy: { createdAt: 'desc' }, take: 30 } },
  });
  assert(job, 404, 'NOT_FOUND', 'Job not found.');
  const context = await publishingContext(current, job.companyId);
  if (job.recruiterId !== current.id && !['OWNER', 'HIRING_MANAGER'].includes(context.role))
    context.canWrite = false;
  const [shortlisted, interviews] = await Promise.all([
    database.application.count({ where: { jobId: id, status: 'SHORTLISTED' } }),
    database.interview.count({
      where: { application: { jobId: id }, status: { in: ['SCHEDULED', 'PROPOSED', 'CONFIRMED'] } },
    }),
  ]);
  return {
    job: { ...job, effectiveStatus: effectiveStatus(job) },
    context,
    statistics: {
      applications: job._count.applications,
      matchedCandidates:
        effectiveStatus(job) === 'PUBLISHED' && context.companyVerification === 'VERIFIED'
          ? job._count.matches
          : 0,
      shortlisted,
      interviews,
      views: null,
    },
    availableActions: context.canWrite ? (jobTransitions[job.status] ?? []) : [],
  };
}
