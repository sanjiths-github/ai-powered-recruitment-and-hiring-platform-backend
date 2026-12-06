import type { Prisma } from '@prisma/client';
import type { Actor } from '../../types/express.js';
import { database, type Transaction } from '../../config/database.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';

/** Owners/managers oversee the company. Recruiters and viewers see assigned jobs only. */
export function authorizedApplicationWhere(current: Actor): Prisma.ApplicationWhereInput {
  if (current.role === 'CANDIDATE') return { candidateId: current.id };
  if (current.role !== 'RECRUITER') return { id: '00000000-0000-0000-0000-000000000000' };
  return {
    job: {
      company: {
        memberships: {
          some: {
            userId: current.id,
            active: true,
            removedAt: null,
          },
        },
      },
      OR: [
        { recruiterId: current.id },
        {
          company: {
            memberships: {
              some: {
                userId: current.id,
                active: true,
                removedAt: null,
                role: { in: ['OWNER', 'HIRING_MANAGER'] },
              },
            },
          },
        },
      ],
    },
  };
}

export async function applicationJobAccess(
  current: Actor,
  job: { companyId: string; recruiterId: string },
  write = false,
  client: Transaction = database,
) {
  const membership = await companyAccess(current, job.companyId, write, client);
  assert(!membership.removedAt, 404, 'NOT_FOUND', 'Application not found.');
  assert(
    ['OWNER', 'HIRING_MANAGER'].includes(membership.role) || job.recruiterId === current.id,
    404,
    'NOT_FOUND',
    'Application not found.',
  );
  return membership;
}
