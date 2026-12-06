import type { Prisma } from '@prisma/client';
import { database, type Transaction } from '../../config/database.js';
import { verifiedRecruiter } from '../../middleware/company-access.js';
import { applicationJobAccess } from '../applications/applicant-policy.js';
import { assert } from '../../utils/errors.js';
import type { Actor } from '../../types/express.js';
import { jobInclude } from '../jobs/job.repository.js';

// 1. Discovery consent is checked on every read, invitation and worker completion.
export function discoverableCandidateWhere(companyId: string): Prisma.CandidateProfileWhereInput {
  return {
    visibility: 'VERIFIED_RECRUITERS',
    openToWork: true,
    user: { deletedAt: null, suspendedAt: null, emailVerifiedAt: { not: null } },
    blockedCompanies: { none: { companyId } },
  };
}
export async function discoveryCompany(
  current: Actor,
  companyId: string,
  client: Transaction = database,
) {
  const member = await verifiedRecruiter(current, companyId, client);
  assert(!member.removedAt, 404, 'NOT_FOUND', 'Company not found.');
  const subscription = await client.subscription.findFirst({
    where: { companyId, active: true },
    include: { plan: true },
  });
  assert(
    subscription,
    403,
    'SUBSCRIPTION_REQUIRED',
    'An active company subscription is required for discovery.',
  );
  return { member, subscription };
}
export async function discoveryJob(current: Actor, id: string, client: Transaction = database) {
  const job = await client.job.findUnique({
    where: { id },
    include: { ...jobInclude, matchingTask: true },
  });
  assert(job, 404, 'NOT_FOUND', 'Vacancy not found.');
  await applicationJobAccess(current, job, true, client);
  await discoveryCompany(current, job.companyId, client);
  assert(
    job.status === 'PUBLISHED' && job.deadline > new Date(),
    409,
    'JOB_NOT_ACTIVE',
    'Select an active published vacancy for discovery.',
  );
  return job;
}
