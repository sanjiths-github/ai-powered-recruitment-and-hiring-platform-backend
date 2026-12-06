// 1. Resolve authorization from current membership, never from a submitted company role.
import type { MembershipRole } from '@prisma/client';
import { database, type Transaction } from '../config/database.js';
import type { Actor } from '../types/express.js';
import { assert } from '../utils/errors.js';

export async function companyAccess(
  current: Actor,
  companyId: string,
  write = false,
  client: Transaction = database,
  roles?: MembershipRole[],
) {
  assert(current.role === 'RECRUITER', 403, 'FORBIDDEN', 'Recruiter account required.');
  const membership = await client.companyMembership.findUnique({
    where: { userId_companyId: { userId: current.id, companyId } },
    include: { company: true },
  });
  assert(
    !membership || membership.active || membership.removedAt,
    403,
    'MEMBERSHIP_SUSPENDED',
    'Your membership has been suspended by your company administrator. Please contact your administrator for assistance.',
  );
  assert(membership?.active && !membership.removedAt, 404, 'NOT_FOUND', 'Company not found.');
  assert(!write || membership.role !== 'VIEWER', 403, 'READ_ONLY', 'This membership is read-only.');
  assert(
    !roles || roles.includes(membership.role),
    403,
    'FORBIDDEN',
    'Company management permission required.',
  );
  return membership;
}

export async function verifiedRecruiter(
  current: Actor,
  companyId: string,
  client: Transaction = database,
) {
  const membership = await companyAccess(current, companyId, true, client);
  const profile = await client.recruiterProfile.findUnique({ where: { userId: current.id } });
  assert(
    current.emailVerified &&
      (membership.role !== 'OWNER' ||
        Boolean(profile?.approved && profile.designation && profile.phone)),
    403,
    'ONBOARDING_REQUIRED',
    'Complete recruiter onboarding and verification first.',
  );
  assert(
    membership.company.verification === 'VERIFIED',
    403,
    'COMPANY_UNVERIFIED',
    'Company verification required.',
  );
  return membership;
}
