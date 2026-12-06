// 1. Public discovery and private company management use separate authorization paths.
import { Router } from 'express';
import { database } from '../../config/database.js';
import { authenticate, actor } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { companyAccess } from '../../middleware/company-access.js';
import { validate } from '../../middleware/validate.js';
import { assert } from '../../utils/errors.js';
import { idParam, paginationSchema } from '../../utils/http.js';
import { jobSchema, jobStatusSchema } from './job.schema.js';
import { jobRepository, publicJob } from './job.repository.js';
import * as controller from './job.controller.js';
import { changeJobStatus } from './job.service.js';

export const jobRoutes = Router();
jobRoutes.get('/', controller.search);
jobRoutes.get('/mine', authenticate, authorize('RECRUITER'), async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  res.json({
    success: true,
    data: await database.job.findMany({
      where: { company: { memberships: { some: { userId: actor(req).id, active: true } } } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  });
});
jobRoutes.get('/:id', async (req, res) => {
  const job = await jobRepository.byId(idParam(req));
  assert(
    job &&
      job.status === 'PUBLISHED' &&
      job.deadline > new Date() &&
      job.company.verification === 'VERIFIED',
    404,
    'NOT_FOUND',
    'Job not found.',
  );
  res.json({ success: true, data: publicJob(job) });
});
jobRoutes.post('/', authenticate, authorize('RECRUITER'), validate(jobSchema), controller.create);
jobRoutes.put('/:id', authenticate, authorize('RECRUITER'), validate(jobSchema), controller.update);
jobRoutes.patch(
  '/:id/status',
  authenticate,
  authorize('RECRUITER'),
  validate(jobStatusSchema),
  async (req, res) => {
    res.json({
      success: true,
      data: await changeJobStatus(actor(req), idParam(req), req.body.status),
    });
  },
);
jobRoutes.get('/:id/manage', authenticate, authorize('RECRUITER'), async (req, res) => {
  const job = await jobRepository.byId(idParam(req));
  assert(job, 404, 'NOT_FOUND', 'Job not found.');
  await companyAccess(actor(req), job.companyId);
  res.json({ success: true, data: job });
});
