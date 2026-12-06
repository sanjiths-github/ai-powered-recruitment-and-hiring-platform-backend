// 1. Saved filters use the exact normal job-search validation contract.
import { Router } from 'express';
import { z } from 'zod';
import { database } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { idParam } from '../../utils/http.js';
import { assert } from '../../utils/errors.js';
import { searchSchema } from '../jobs/job.schema.js';

export const preferenceRoutes = Router();
preferenceRoutes.use(
  ['/saved-searches', '/companies/:id/follow'],
  authenticate,
  authorize('CANDIDATE'),
);
preferenceRoutes.get('/saved-searches', async (req, res) => {
  res.json({
    success: true,
    data: await database.savedSearch.findMany({ where: { userId: actor(req).id }, take: 100 }),
  });
});
preferenceRoutes.post(
  '/saved-searches',
  validate(
    z
      .object({
        name: z.string().trim().min(1).max(100),
        filters: searchSchema,
        alertsEnabled: z.boolean().default(false),
      })
      .strict(),
  ),
  async (req, res) => {
    const count = await database.savedSearch.count({ where: { userId: actor(req).id } });
    assert(count < 20, 403, 'SAVED_SEARCH_LIMIT', 'At most 20 saved searches are supported.');
    res.status(201).json({
      success: true,
      data: await database.savedSearch.create({ data: { userId: actor(req).id, ...req.body } }),
    });
  },
);
preferenceRoutes.delete('/saved-searches/:id', async (req, res) => {
  await database.savedSearch.deleteMany({ where: { id: idParam(req), userId: actor(req).id } });
  res.json({ success: true, data: {} });
});
preferenceRoutes.put('/companies/:id/follow', async (req, res) => {
  const companyId = idParam(req);
  assert(
    await database.company.findFirst({ where: { id: companyId, verification: 'VERIFIED' } }),
    404,
    'NOT_FOUND',
    'Verified company not found.',
  );
  const key = { userId: actor(req).id, companyId };
  res.json({
    success: true,
    data: await database.companyFollower.upsert({
      where: { userId_companyId: key },
      create: key,
      update: {},
    }),
  });
});
preferenceRoutes.delete('/companies/:id/follow', async (req, res) => {
  await database.companyFollower.deleteMany({
    where: { userId: actor(req).id, companyId: idParam(req) },
  });
  res.json({ success: true, data: {} });
});
