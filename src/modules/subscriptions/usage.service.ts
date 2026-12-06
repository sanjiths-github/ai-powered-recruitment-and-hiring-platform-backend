// 1. Monthly reservations are serializable with the feature being consumed.
import type { Transaction } from '../../config/database.js';
import { assert } from '../../utils/errors.js';

export async function reserveUsage(
  client: Transaction,
  userId: string,
  metric: 'AI' | 'INVITATION',
  companyId?: string,
): Promise<void> {
  const subscription = await client.subscription.findFirst({
    where: companyId ? { companyId, active: true } : { userId, active: true },
    include: { plan: true },
  });
  const user = await client.user.findUniqueOrThrow({ where: { id: userId } });
  const name = user.role === 'RECRUITER' ? 'RECRUITER_FREE' : 'CANDIDATE_FREE';
  const plan =
    subscription?.plan ??
    (await client.plan.upsert({
      where: { name },
      update: {},
      create: {
        name,
        jobLimit: user.role === 'RECRUITER' ? 2 : 0,
        aiMonthlyLimit: user.role === 'RECRUITER' ? 20 : 10,
        invitationMonthlyLimit: user.role === 'RECRUITER' ? 20 : 0,
      },
    }));
  const limit = metric === 'AI' ? plan.aiMonthlyLimit : plan.invitationMonthlyLimit;
  const period = new Date().toISOString().slice(0, 7);
  if (companyId) {
    assert(
      subscription,
      403,
      'SUBSCRIPTION_REQUIRED',
      'An active company subscription is required.',
    );
    const key = { companyId, metric, period };
    const counter = await client.companyUsageCounter.upsert({
      where: { companyId_metric_period: key },
      create: { ...key, count: 0 },
      update: {},
    });
    assert(
      limit < 0 || counter.count < limit,
      403,
      'USAGE_LIMIT',
      'Company monthly usage allowance reached.',
    );
    await client.companyUsageCounter.update({
      where: { companyId_metric_period: key },
      data: { count: { increment: 1 } },
    });
    return;
  }
  const key = { userId, metric, period };
  const counter = await client.usageCounter.upsert({
    where: { userId_metric_period: key },
    create: { ...key, count: 0 },
    update: {},
  });
  assert(
    limit < 0 || counter.count < limit,
    403,
    'USAGE_LIMIT',
    'Monthly usage allowance reached.',
  );
  await client.usageCounter.update({
    where: { userId_metric_period: key },
    data: { count: { increment: 1 } },
  });
}
