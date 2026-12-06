// 1. Mock subscriptions are database-backed entitlements; no money is charged.
import { Router } from 'express';
import { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { companyAccess } from '../../middleware/company-access.js';
import { validate } from '../../middleware/validate.js';

export const subscriptionRoutes = Router();
subscriptionRoutes.use(authenticate);
subscriptionRoutes.get('/plans', async (_req, res) => {
  res.json({ success: true, mode: 'mock', data: await database.plan.findMany() });
});
subscriptionRoutes.get('/me', async (req, res) => {
  const userId = actor(req).id;
  const [subscriptions, usage, companyUsage] = await Promise.all([
    database.subscription.findMany({
      where: {
        active: true,
        OR: [{ userId }, { company: { memberships: { some: { userId, active: true } } } }],
      },
      include: { plan: true },
    }),
    database.usageCounter.findMany({
      where: { userId, period: new Date().toISOString().slice(0, 7) },
    }),
    database.companyUsageCounter.findMany({
      where: {
        company: { memberships: { some: { userId, active: true } } },
        period: new Date().toISOString().slice(0, 7),
      },
    }),
  ]);
  res.json({ success: true, mode: 'mock', data: { subscriptions, usage, companyUsage } });
});
subscriptionRoutes.post(
  '/assign',
  authorize('ADMIN'),
  validate(
    z
      .object({
        planId: z.string().uuid(),
        userId: z.string().uuid().optional(),
        companyId: z.string().uuid().optional(),
      })
      .strict()
      .refine(
        (value) => Boolean(value.userId) !== Boolean(value.companyId),
        'Specify exactly one owner.',
      ),
  ),
  async (req, res) => {
    const data = await transaction(async (client) => {
      await client.subscription.updateMany({
        where: {
          userId: req.body.userId ?? undefined,
          companyId: req.body.companyId ?? undefined,
          active: true,
        },
        data: { active: false },
      });
      const subscription = await client.subscription.create({ data: req.body });
      await client.auditLog.create({
        data: {
          actorId: actor(req).id,
          action: 'MOCK_SUBSCRIPTION_ASSIGNED',
          resourceId: subscription.id,
        },
      });
      return subscription;
    });
    res.status(201).json({ success: true, mode: 'mock', data });
  },
);
subscriptionRoutes.get('/company/:id', async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  await companyAccess(actor(req), id);
  res.json({
    success: true,
    data: await database.subscription.findFirst({
      where: { companyId: id, active: true },
      include: { plan: true },
    }),
  });
});
