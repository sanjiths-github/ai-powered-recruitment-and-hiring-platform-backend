import { database, type Transaction } from '../../config/database.js';
import { assert } from '../../utils/errors.js';
export async function checkTeamCapacity(
  companyId: string,
  client: Transaction = database,
  reservePending = true,
) {
  const [subscription, active, pending] = await Promise.all([
    client.subscription.findFirst({ where: { companyId, active: true }, include: { plan: true } }),
    client.companyMembership.count({ where: { companyId, active: true, removedAt: null } }),
    client.companyInvitation.count({
      where: { companyId, acceptedAt: null, cancelledAt: null, expiresAt: { gt: new Date() } },
    }),
  ]);
  assert(subscription, 403, 'PLAN_REQUIRED', 'An active company subscription is required.');
  assert(
    active + (reservePending ? pending : 0) < subscription.plan.teamLimit,
    409,
    'TEAM_CAPACITY',
    'The company team limit has been reached.',
  );
}
