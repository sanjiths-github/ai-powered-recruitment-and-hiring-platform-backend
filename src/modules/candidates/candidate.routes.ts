// 1. Candidates manage only their own private profile and saved jobs.
import { Router } from 'express';
import { database, transaction } from '../../config/database.js';
import { emitCompanyEvent } from '../companies/company-profile.service.js';
import { authenticate, actor } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { idParam } from '../../utils/http.js';
import { assert } from '../../utils/errors.js';
import { candidateSchema } from './candidate.schema.js';
import * as service from './candidate.service.js';

export const candidateRoutes = Router();
candidateRoutes.use(authenticate, authorize('CANDIDATE'));
candidateRoutes.get('/me', async (req, res) => {
  const data = await service.candidateProfile(actor(req).id);
  res.json({
    success: true,
    data: { ...data, completionPercentage: service.profileCompletion(data) },
  });
});
candidateRoutes.patch('/me', validate(candidateSchema), async (req, res) => {
  res.json({ success: true, data: await service.updateCandidate(actor(req).id, req.body) });
});
candidateRoutes.get('/me/blocked-companies', async (req, res) =>
  res.json({
    success: true,
    data: await database.candidateCompanyBlock.findMany({
      where: { candidateId: actor(req).id },
      select: { companyId: true, createdAt: true },
    }),
  }),
);
candidateRoutes.put('/me/blocked-companies/:id', async (req, res) => {
  const companyId = idParam(req);
  await transaction(async (client) => {
    assert(
      await client.company.findUnique({ where: { id: companyId }, select: { id: true } }),
      404,
      'NOT_FOUND',
      'Company not found.',
    );
    await client.candidateCompanyBlock.upsert({
      where: { candidateId_companyId: { candidateId: actor(req).id, companyId } },
      create: { candidateId: actor(req).id, companyId },
      update: {},
    });
    await emitCompanyEvent(client, companyId, 'candidate:visibility-updated', {});
  });
  res.json({ success: true, data: { blocked: true } });
});
candidateRoutes.delete('/me/blocked-companies/:id', async (req, res) => {
  const companyId = idParam(req);
  await database.candidateCompanyBlock.deleteMany({
    where: { candidateId: actor(req).id, companyId },
  });
  res.json({ success: true, data: { blocked: false } });
});
candidateRoutes.get('/me/saved-jobs', async (req, res) => {
  res.json({
    success: true,
    data: await database.savedJob.findMany({
      where: { userId: actor(req).id },
      select: { jobId: true },
      take: 100,
    }),
  });
});
candidateRoutes.put('/me/saved-jobs/:id', async (req, res) => {
  const jobId = idParam(req);
  const job = await database.job.findFirst({
    where: {
      id: jobId,
      status: 'PUBLISHED',
      deadline: { gt: new Date() },
      company: { verification: 'VERIFIED' },
    },
  });
  assert(job, 404, 'NOT_FOUND', 'Job not found.');
  const key = { userId: actor(req).id, jobId };
  res.json({
    success: true,
    data: await database.savedJob.upsert({ where: { userId_jobId: key }, update: {}, create: key }),
  });
});
candidateRoutes.delete('/me/saved-jobs/:id', async (req, res) => {
  await database.savedJob.deleteMany({ where: { userId: actor(req).id, jobId: idParam(req) } });
  res.json({ success: true, data: {} });
});
