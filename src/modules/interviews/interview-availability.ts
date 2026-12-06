import { database } from '../../config/database.js';
import { companyAccess } from '../../middleware/company-access.js';
import type { Actor } from '../../types/express.js';
import { assert } from '../../utils/errors.js';

// Return proposed slots only. Interviews in other workspaces remain confidential.
export async function platformAvailability(
  current: Actor,
  input: {
    companyId: string;
    candidateId: string;
    panelIds: string[];
    scheduledAt: string;
    duration: number;
  },
) {
  const member = await companyAccess(current, input.companyId, true);
  const application = await database.application.findFirst({
    where: {
      candidateId: input.candidateId,
      job: {
        companyId: input.companyId,
        ...(['OWNER', 'HIRING_MANAGER'].includes(member.role) ? {} : { recruiterId: current.id }),
      },
    },
  });
  assert(
    application,
    404,
    'NOT_FOUND',
    'An authorized application is required to check availability.',
  );
  const panelIds = [...new Set([current.id, ...input.panelIds])];
  const members = await database.companyMembership.count({
    where: {
      companyId: input.companyId,
      userId: { in: panelIds },
      active: true,
      removedAt: null,
      user: { deletedAt: null, suspendedAt: null },
    },
  });
  assert(members === panelIds.length, 422, 'INVALID_PANEL', 'Select active company interviewers.');
  const requested = new Date(input.scheduledAt);
  const rows = await database.interview.findMany({
    where: {
      status: { in: ['SCHEDULED', 'PROPOSED', 'CONFIRMED', 'IN_PROGRESS', 'RESCHEDULE_REQUESTED'] },
      scheduledAt: {
        gte: new Date(requested.getTime() - 8 * 3600000),
        lte: new Date(requested.getTime() + 24 * 3600000),
      },
      OR: [
        { application: { candidateId: input.candidateId } },
        { organizerId: { in: panelIds } },
        { participants: { some: { userId: { in: panelIds } } } },
      ],
    },
    select: { scheduledAt: true, duration: true },
  });
  const suggestions: string[] = [];
  for (let n = 0; n < 32 && suggestions.length < 3; n++) {
    const start = new Date(requested.getTime() + n * 30 * 60000),
      end = start.getTime() + input.duration * 60000;
    if (
      !rows.some(
        (r) =>
          r.scheduledAt.getTime() < end &&
          r.scheduledAt.getTime() + r.duration * 60000 > start.getTime(),
      )
    )
      suggestions.push(start.toISOString());
  }
  return {
    platform: suggestions[0] === requested.toISOString() ? 'AVAILABLE' : 'BUSY',
    suggestions,
    external: 'UNKNOWN',
    warning:
      'External availability requires authorized Google calendars. Final scheduling rechecks platform conflicts.',
  };
}
