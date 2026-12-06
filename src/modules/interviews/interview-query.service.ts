import type { Prisma } from '@prisma/client';
import { database } from '../../config/database.js';
import type { Actor } from '../../types/express.js';
import { interviewWhere, interviewAccess, interviewInclude } from './interview.policy.js';
import { companyAccess } from '../../middleware/company-access.js';
import { conversationAccess } from '../conversations/conversation.service.js';
import { scoreWeights } from './interview.schema.js';

export async function projectInterview(
  current: Actor,
  row: Awaited<ReturnType<typeof interviewAccess>>,
) {
  const ids = [
    ...new Set(
      [
        row.organizerId,
        row.scheduledById,
        row.application.job.recruiterId,
        ...row.participants.map((p) => p.userId),
      ].filter((id): id is string => Boolean(id)),
    ),
  ];
  const users = await database.user.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      name: true,
      recruiter: { select: { designation: true } },
      memberships: {
        where: { companyId: row.application.job.companyId },
        select: { professional: true },
      },
    },
  });
  const person = (id: string | null) => {
    const u = users.find((u) => u.id === id);
    return u
      ? {
          id: u.id,
          name: u.name,
          designation:
            (u.memberships[0]?.professional as { designation?: string })?.designation ??
            u.recruiter?.designation ??
            '',
        }
      : null;
  };
  let conversationId: string | null = null;
  if (row.application.conversation) {
    try {
      await conversationAccess(current, row.application.conversation.id);
      conversationId = row.application.conversation.id;
    } catch {
      /* Shared interview visibility does not authorize private messaging. */
    }
  }
  const basic = {
    id: row.id,
    applicationId: row.applicationId,
    job: { id: row.application.job.id, title: row.application.job.title },
    company: { id: row.application.job.companyId, ...row.application.job.company },
    candidate: {
      id: row.application.candidate.id,
      name: row.application.candidate.name,
      headline:
        (row.application.professionalSnapshot as { headline?: string } | null)?.headline ?? '',
    },
    title: row.title,
    round: row.round,
    provider: row.provider,
    status: row.status,
    candidateResponse: row.candidateResponse,
    externalResponse: row.externalResponse,
    scheduledAt: row.scheduledAt,
    endAt: new Date(row.scheduledAt.getTime() + row.duration * 60000),
    duration: row.duration,
    timezone: row.timezone,
    meetingUrl: row.meetingUrl,
    instructions: row.instructions,
    description: row.description,
    requiredDocuments: row.requiredDocuments,
    revision: row.revision,
    syncStatus: row.syncStatus,
    syncError: row.syncError,
    googleEventUrl: row.googleEventUrl,
    calendarNotificationStatus: row.calendarNotificationStatus,
    lastSyncedAt: row.lastSyncedAt,
    responsibleRecruiter: person(row.application.job.recruiterId),
    scheduledBy: person(row.scheduledById),
    organizer: person(row.organizerId),
    panel: row.participants.map((p) => ({ ...person(p.userId), role: p.role, status: p.status })),
    conversationId,
    resume: row.application.resume
      ? { id: row.application.resume.id, name: row.application.resume.name }
      : null,
  };
  if (current.role === 'CANDIDATE')
    return {
      ...basic,
      canRespond:
        ['SCHEDULED', 'PROPOSED', 'CONFIRMED', 'RESCHEDULE_REQUESTED'].includes(row.status) &&
        row.scheduledAt > new Date(),
    };
  const member = await companyAccess(current, row.application.job.companyId);
  const canManage =
    member.role !== 'VIEWER' &&
    (['OWNER', 'HIRING_MANAGER'].includes(member.role) ||
      row.organizerId === current.id ||
      row.application.job.recruiterId === current.id);
  return {
    ...basic,
    canManage,
    canFeedback: member.role !== 'VIEWER' && row.participants.some((p) => p.userId === current.id),
    canPrepare: member.role !== 'VIEWER' || row.participants.some((p) => p.userId === current.id),
    reminderMinutes: row.reminderMinutes,
    sendCalendarInvites: row.sendCalendarInvites,
    scoreWeights: row.scorecard ?? scoreWeights,
    emailDelivery: await database.interviewReminder.findMany({
      where: { interviewId: row.id, minutes: -1, revision: row.revision },
      select: { userId: true, status: true, sentAt: true },
    }),
  };
}
export async function listInterviews(
  current: Actor,
  query: {
    companyId?: string;
    page: number;
    limit: number;
    q?: string;
    status?: string;
    scope?: string;
    from?: string;
    to?: string;
    candidateResponse?: string;
    sort?: string;
    rescheduled?: boolean;
  },
) {
  if (current.role === 'RECRUITER' && query.companyId)
    await companyAccess(current, query.companyId);
  const where: Prisma.InterviewWhereInput = { AND: [interviewWhere(current, query.companyId)] };
  const conditions = where.AND as Prisma.InterviewWhereInput[];
  if (query.status === 'UPCOMING')
    conditions.push({
      status: { in: ['SCHEDULED', 'PROPOSED', 'CONFIRMED', 'RESCHEDULE_REQUESTED'] },
      scheduledAt: { gte: new Date() },
    });
  else if (query.status)
    conditions.push({
      status:
        query.status === 'SCHEDULED'
          ? { in: ['SCHEDULED', 'PROPOSED', 'CONFIRMED', 'RESCHEDULE_REQUESTED'] }
          : query.status,
    });
  if (query.candidateResponse) conditions.push({ candidateResponse: query.candidateResponse });
  if (query.rescheduled) conditions.push({ revisions: { some: { revision: { gt: 1 } } } });
  if (query.scope === 'scheduled-by-me') conditions.push({ scheduledById: current.id });
  if (query.scope === 'assigned-to-me')
    conditions.push({ application: { job: { recruiterId: current.id } } });
  if (query.scope === 'participating')
    conditions.push({ participants: { some: { userId: current.id } } });
  if (query.scope === 'others') conditions.push({ scheduledById: { not: current.id } });
  if (query.from || query.to)
    conditions.push({
      scheduledAt: {
        gte: query.from ? new Date(query.from) : undefined,
        lt: query.to ? new Date(query.to) : undefined,
      },
    });
  if (query.q)
    conditions.push({
      OR: [
        { title: { contains: query.q, mode: 'insensitive' } },
        { application: { candidate: { name: { contains: query.q, mode: 'insensitive' } } } },
        { application: { job: { title: { contains: query.q, mode: 'insensitive' } } } },
      ],
    });
  const [rows, total, groups] = await Promise.all([
    database.interview.findMany({
      where,
      include: interviewInclude,
      take: query.limit,
      skip: (query.page - 1) * query.limit,
      orderBy: { scheduledAt: query.sort === 'latest' ? 'desc' : 'asc' },
    }),
    database.interview.count({ where }),
    database.interview.groupBy({
      by: ['status'],
      where: interviewWhere(current, query.companyId),
      _count: true,
    }),
  ]);
  const count = (statuses: string[]) =>
    groups.filter((g) => statuses.includes(g.status)).reduce((s, g) => s + g._count, 0);
  return {
    items: await Promise.all(rows.map((row) => projectInterview(current, row))),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.limit)),
    },
    statistics: {
      scheduled: count(['SCHEDULED', 'PROPOSED', 'CONFIRMED', 'RESCHEDULE_REQUESTED']),
      inProgress: count(['IN_PROGRESS']),
      completed: count(['COMPLETED']),
      cancelled: count(['CANCELLED']),
      noShow: count(['NO_SHOW']),
      all: count(groups.map((g) => g.status)),
    },
  };
}
