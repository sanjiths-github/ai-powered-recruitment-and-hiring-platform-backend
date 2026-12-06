import { privateConversationWhere } from '../conversations/conversation-policy.js';
import { matchingStatistics } from '../job-matching/discovery.service.js';
// ======================================================
// 1. Company-scoped dashboard projections and documented metrics
// ======================================================
import type { Prisma } from '@prisma/client';
import { database } from '../../config/database.js';
import { companyAccess } from '../../middleware/company-access.js';
import type { Actor } from '../../types/express.js';
import { authorizedApplicationWhere } from '../applications/applicant-policy.js';

function dateKey(value: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  return ['year', 'month', 'day']
    .map((type) => parts.find((part) => part.type === type)!.value)
    .join('-');
}

/** Activity counts publications plus submitted applications, including all zero days. */
export async function recruiterDashboard(current: Actor, companyId: string, status?: string) {
  const membership = await companyAccess(current, companyId);
  const now = new Date();
  const week = new Date(now.getTime() - 7 * 86400000);
  const prior = new Date(now.getTime() - 14 * 86400000);
  const company = await database.company.findUniqueOrThrow({
    where: { id: companyId },
    include: { verifications: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  const profile = await database.recruiterProfile.findUniqueOrThrow({
    where: { userId: current.id },
  });
  const timezone = (profile.details as { timezone?: string }).timezone ?? 'Asia/Kolkata';
  const companyScope = ['OWNER', 'HIRING_MANAGER'].includes(membership.role);
  const jobWhere: Prisma.JobWhereInput = {
    companyId,
    ...(!companyScope ? { recruiterId: current.id } : {}),
  };
  const applicationWhere: Prisma.ApplicationWhereInput = {
    AND: [{ job: { companyId } }, authorizedApplicationWhere(current)],
  };
  const activeWhere: Prisma.JobWhereInput = {
    ...jobWhere,
    status: 'PUBLISHED',
    deadline: { gt: now },
    company: { verification: 'VERIFIED' },
  };
  const [
    groups,
    activeJobs,
    applicationCount,
    jobsWeek,
    jobsPrior,
    appsWeek,
    appsPrior,
    storedMatches,
    jobs,
    recentApplications,
    interviews,
    conversations,
    publications,
    submissions,
    subscription,
    usage,
    notifications,
  ] = await Promise.all([
    database.job.groupBy({ by: ['status'], where: jobWhere, _count: true }),
    database.job.count({ where: activeWhere }),
    database.application.count({ where: applicationWhere }),
    database.job.count({ where: { ...jobWhere, createdAt: { gte: week } } }),
    database.job.count({ where: { ...jobWhere, createdAt: { gte: prior, lt: week } } }),
    database.application.count({ where: { ...applicationWhere, createdAt: { gte: week } } }),
    database.application.count({
      where: { ...applicationWhere, createdAt: { gte: prior, lt: week } },
    }),
    (async () => {
      const jobs = await database.job.findMany({ where: activeWhere, select: { id: true } });
      return matchingStatistics(jobs.map((job) => job.id));
    })(),
    database.job.findMany({
      where: { ...jobWhere, ...(status ? { status: status as Prisma.EnumJobStatusFilter } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: {
        id: true,
        title: true,
        status: true,
        publishedAt: true,
        createdAt: true,
        category: { select: { name: true } },
        _count: { select: { applications: true } },
      },
    }),
    database.application.findMany({
      where: applicationWhere,
      orderBy: { createdAt: 'desc' },
      take: 3,
      select: {
        id: true,
        status: true,
        candidate: { select: { name: true } },
        job: { select: { title: true } },
      },
    }),
    database.interview.findMany({
      where: {
        application: applicationWhere,
        scheduledAt: { gt: now },
        status: { in: ['SCHEDULED', 'PROPOSED', 'CONFIRMED', 'RESCHEDULE_REQUESTED'] },
      },
      orderBy: { scheduledAt: 'asc' },
      take: 3,
      select: {
        id: true,
        title: true,
        type: true,
        scheduledAt: true,
        timezone: true,
        application: {
          select: { candidate: { select: { name: true } }, job: { select: { title: true } } },
        },
      },
    }),
    (async () => {
      const visible = await database.conversationParticipant.findMany({
        where: { userId: current.id, revokedAt: null },
        select: { conversationId: true, fromEpoch: true },
      });
      return database.conversation.findMany({
        where: {
          application: applicationWhere,
          ...privateConversationWhere(current),
          OR: visible.map((p) => ({
            id: p.conversationId,
            messages: { some: { epoch: { gte: p.fromEpoch } } },
          })),
        },
        include: {
          application: { select: { candidate: { select: { name: true } } } },
          messages: {
            where: {
              OR: visible.map((p) => ({
                conversationId: p.conversationId,
                epoch: { gte: p.fromEpoch },
              })),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 1,
            select: { text: true, createdAt: true },
          },
        },
      });
    })(),
    database.job.findMany({
      where: { ...jobWhere, publishedAt: { gte: new Date(now.getTime() - 15 * 86400000) } },
      select: { publishedAt: true },
    }),
    database.application.findMany({
      where: { ...applicationWhere, createdAt: { gte: new Date(now.getTime() - 15 * 86400000) } },
      select: { createdAt: true },
    }),
    database.subscription.findFirst({
      where: { companyId, active: true },
      include: { plan: true },
    }),
    database.companyUsageCounter.findMany({
      where: { companyId, period: now.toISOString().slice(0, 7) },
    }),
    database.notification.count({ where: { userId: current.id, readAt: null } }),
  ]);
  const counts = Object.fromEntries(groups.map((group) => [group.status, group._count]));
  const latestConversations = conversations
    .sort((a, b) => b.messages[0].createdAt.getTime() - a.messages[0].createdAt.getTime())
    .slice(0, 3);
  const messages = await Promise.all(
    latestConversations.map(async (conversation) => ({
      id: conversation.id,
      candidateName: conversation.application.candidate.name,
      text: conversation.messages[0].text,
      createdAt: conversation.messages[0].createdAt,
      unreadCount: await database.message.count({
        where: {
          conversationId: conversation.id,
          epoch: {
            gte: (
              await database.conversationParticipant.findUniqueOrThrow({
                where: {
                  conversationId_userId: { conversationId: conversation.id, userId: current.id },
                },
              })
            ).fromEpoch,
          },
          senderId: { not: current.id },
          receipts: { none: { userId: current.id, readAt: { not: null } } },
        },
      }),
    })),
  );
  const today = new Date(`${dateKey(now, timezone)}T00:00:00Z`);
  const activity = Array.from({ length: 14 }, (_, index) => {
    const date = new Date(today.getTime() - (13 - index) * 86400000).toISOString().slice(0, 10);
    const jobsPublished = publications.filter(
      (job) => job.publishedAt && dateKey(job.publishedAt, timezone) === date,
    ).length;
    const applications = submissions.filter(
      (application) => dateKey(application.createdAt, timezone) === date,
    ).length;
    return { date, jobsPublished, applications, total: jobsPublished + applications };
  });
  return {
    company,
    membershipRole: membership.role,
    scope: companyScope ? 'COMPANY_STATISTICS_PERSONAL_MESSAGES' : 'ASSIGNED_RECRUITMENT',
    personal: {
      postedJobs: await database.job.count({ where: { companyId, createdById: current.id } }),
      assignedJobs: await database.job.count({ where: { companyId, recruiterId: current.id } }),
      assignedApplicants: await database.application.count({
        where: { job: { companyId, recruiterId: current.id } },
      }),
    },
    timezone,
    canPublish:
      current.emailVerified &&
      (membership.role !== 'OWNER' || profile.approved) &&
      company.verification === 'VERIFIED' &&
      membership.role !== 'VIEWER' &&
      Boolean(subscription) &&
      ((subscription?.plan.jobLimit ?? 0) < 0 || activeJobs < (subscription?.plan.jobLimit ?? 0)),
    statistics: {
      totalJobs: groups.reduce((sum, group) => sum + group._count, 0),
      activeJobs,
      totalApplications: applicationCount,
      matchedCandidates: storedMatches.matchedCandidates,
      jobsWeeklyChange: jobsWeek - jobsPrior,
      applicationsWeeklyChange: appsWeek - appsPrior,
    },
    counts,
    jobs,
    recentApplications,
    upcomingInterviews: interviews,
    messages,
    activity,
    subscription,
    usage,
    unreadNotifications: notifications,
    usageResetAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
    metrics: {
      activity: 'Job publications plus submitted applications per recruiter-local calendar day.',
      matches:
        'Unique currently discoverable candidates with a stored relevance score of at least 60 for currently active company jobs. No model is called.',
    },
  };
}
