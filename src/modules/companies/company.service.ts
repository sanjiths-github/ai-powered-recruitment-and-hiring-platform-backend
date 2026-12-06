// 1. Company creation atomically establishes ownership and a real free subscription.
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';
import { slugify } from '../../utils/http.js';
import type { Actor } from '../../types/express.js';
import type { companySchema } from './company.schema.js';
import { emitCompanyEvent } from './company-profile.service.js';

export async function createCompany(current: Actor, input: z.infer<typeof companySchema>) {
  assert(current.emailVerified, 403, 'EMAIL_UNVERIFIED', 'Verify your email first.');
  const domain = new URL(input.website).hostname.toLowerCase().replace(/^www\./, '');
  return transaction(async (client) => {
    const plan = await client.plan.upsert({
      where: { name: 'RECRUITER_FREE' },
      update: {},
      create: {
        name: 'RECRUITER_FREE',
        jobLimit: 2,
        aiMonthlyLimit: 20,
        invitationMonthlyLimit: 20,
      },
    });
    return client.company.create({
      data: {
        ...input,
        domain,
        slug: `${slugify(input.name)}-${randomUUID().slice(0, 8)}`,
        memberships: { create: { userId: current.id, role: 'OWNER' } },
        subscriptions: { create: { planId: plan.id } },
      },
    });
  });
}

export async function onboarding(current: Actor) {
  const profile = await database.recruiterProfile.findUnique({ where: { userId: current.id } });
  const memberships = await database.companyMembership.findMany({
    where: { userId: current.id, active: true },
    include: {
      company: { include: { verifications: { orderBy: { createdAt: 'desc' }, take: 3 } } },
    },
  });
  let status = 'COMPLETED';
  if (!memberships.length) {
    const suspended = await database.companyMembership.findFirst({
      where: { userId: current.id, active: false, removedAt: null },
    });
    assert(
      !suspended,
      403,
      'MEMBERSHIP_SUSPENDED',
      'Your membership has been suspended by your company administrator. Please contact your administrator for assistance.',
    );
  }
  if (!current.emailVerified) status = 'EMAIL_PENDING';
  else if (
    (!profile?.designation || !profile.phone) &&
    !memberships.some((m) => m.role !== 'OWNER')
  )
    status = 'PROFILE_PENDING';
  else if (!memberships.length) status = 'COMPANY_PENDING';
  else if (memberships.every((item) => item.company.verification === 'SUSPENDED'))
    status = 'SUSPENDED';
  else if (memberships.every((item) => item.company.verification === 'REJECTED'))
    status = 'VERIFICATION_REJECTED';
  else if (
    (!profile?.approved && !memberships.some((m) => m.role !== 'OWNER')) ||
    !memberships.some((item) => item.company.verification === 'VERIFIED')
  )
    status = 'VERIFICATION_PENDING';
  return { status, profile, memberships };
}

export async function submitVerification(current: Actor, companyId: string) {
  return transaction(async (client) => {
    await companyAccess(current, companyId, true, client, ['OWNER', 'HIRING_MANAGER']);
    const company = await client.company.findUniqueOrThrow({ where: { id: companyId } });
    assert(
      company.verification !== 'SUSPENDED',
      403,
      'COMPANY_SUSPENDED',
      'A suspended company cannot request verification.',
    );
    await client.company.update({ where: { id: companyId }, data: { verification: 'PENDING' } });
    await emitCompanyEvent(client, companyId, 'company:verification-updated');
    return client.companyVerification.create({ data: { companyId } });
  });
}
