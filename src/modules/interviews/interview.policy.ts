import type { Prisma } from '@prisma/client';
import { database, type Transaction } from '../../config/database.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';
import type { Actor } from '../../types/express.js';
export const interviewInclude = {
  application: {
    include: {
      candidate: { select: { id: true, name: true, email: true } },
      job: {
        select: {
          id: true,
          title: true,
          companyId: true,
          recruiterId: true,
          company: { select: { name: true, slug: true } },
        },
      },
      resume: { select: { id: true, name: true } },
      conversation: { select: { id: true } },
    },
  },
  participants: true,
} satisfies Prisma.InterviewInclude;
// Company interview collaboration deliberately does not grant application chat access.
export async function interviewAccess(
  current: Actor,
  id: string,
  operation: 'view' | 'manage' | 'feedback' = 'view',
  client: Transaction = database,
) {
  const row = await client.interview.findUnique({ where: { id }, include: interviewInclude });
  assert(row, 404, 'NOT_FOUND', 'Interview not found.');
  if (current.role === 'CANDIDATE') {
    assert(
      operation === 'view' && row.application.candidateId === current.id,
      404,
      'NOT_FOUND',
      'Interview not found.',
    );
    return row;
  }
  const member = await companyAccess(
    current,
    row.application.job.companyId,
    operation !== 'view',
    client,
  );
  const panel = row.participants.some((p) => p.userId === current.id);
  assert(member.role !== 'VIEWER' || panel, 404, 'NOT_FOUND', 'Interview not found.');
  if (operation === 'manage')
    assert(
      ['OWNER', 'HIRING_MANAGER'].includes(member.role) ||
        row.organizerId === current.id ||
        row.application.job.recruiterId === current.id,
      403,
      'INTERVIEW_MANAGEMENT_REQUIRED',
      'Only the responsible recruiter, organizer or company manager can manage this interview.',
    );
  if (operation === 'feedback')
    assert(
      panel,
      403,
      'INTERVIEW_PANEL_REQUIRED',
      'Only assigned panel members can submit feedback.',
    );
  return row;
}
export function interviewWhere(current: Actor, companyId?: string): Prisma.InterviewWhereInput {
  if (current.role === 'CANDIDATE') return { application: { candidateId: current.id } };
  return {
    application: {
      job: {
        companyId,
        company: { memberships: { some: { userId: current.id, active: true, removedAt: null } } },
      },
    },
    OR: [
      {
        application: {
          job: {
            company: {
              memberships: {
                some: {
                  userId: current.id,
                  active: true,
                  removedAt: null,
                  role: { not: 'VIEWER' },
                },
              },
            },
          },
        },
      },
      { participants: { some: { userId: current.id } } },
    ],
  };
}
export async function assertCalendarEditor(
  current: Actor,
  row: Awaited<ReturnType<typeof interviewAccess>>,
  client: Transaction = database,
) {
  if (!row.connectionId) return;
  const c = await client.googleOAuthConnection.findUnique({ where: { id: row.connectionId } });
  const member = await companyAccess(current, row.application.job.companyId, true, client);
  assert(
    c &&
      (c.userId === current.id ||
        (c.delegateManagers && ['OWNER', 'HIRING_MANAGER'].includes(member.role))),
    403,
    'CALENDAR_ORGANIZER_REQUIRED',
    'The calendar organizer must make this change or explicitly delegate calendar management to company managers.',
  );
}
