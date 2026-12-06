import { Router } from 'express';
import { z } from 'zod';
import { companyAccess } from '../../middleware/company-access.js';
import { jobFields } from './job.schema.js';
import { transaction } from '../../config/database.js';
import { authenticate, actor } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { verifiedRecruiter } from '../../middleware/company-access.js';
import { idParam } from '../../utils/http.js';
import { assert } from '../../utils/errors.js';
import {
  managementQuery,
  listManagedJobs,
  publishingContext,
  managedJob,
} from './job-management.service.js';
import { draftJobSchema } from './job.schema.js';
import { saveJob, duplicateJob, queueMatching } from './job-write.service.js';
import { discoveryJob } from '../job-matching/discovery-policy.js';
export const jobManagementRoutes = Router();
jobManagementRoutes.use('/recruiters/jobs', authenticate, authorize('RECRUITER'));
jobManagementRoutes.get('/recruiters/jobs', async (req, res) =>
  res.json({
    success: true,
    data: await listManagedJobs(actor(req), managementQuery.parse(req.query)),
  }),
);
jobManagementRoutes.get('/recruiters/jobs/context/:id', async (req, res) =>
  res.json({ success: true, data: await publishingContext(actor(req), idParam(req)) }),
);
jobManagementRoutes.get('/recruiters/jobs/form/:id', async (req, res) => {
  await companyAccess(actor(req), idParam(req));
  res.json({
    success: true,
    data: {
      schema: z.toJSONSchema(draftJobSchema, { io: 'input', unrepresentable: 'any' }),
      publishSchema: z.toJSONSchema(jobFields, { io: 'input', unrepresentable: 'any' }),
    },
  });
});
jobManagementRoutes.put('/recruiters/jobs/drafts/:id', async (req, res) =>
  res.json({
    success: true,
    data: await saveJob(actor(req), draftJobSchema.parse(req.body), idParam(req), true, true),
  }),
);
jobManagementRoutes.get('/recruiters/jobs/:id', async (req, res) =>
  res.json({ success: true, data: await managedJob(actor(req), idParam(req)) }),
);
jobManagementRoutes.post('/recruiters/jobs/:id/duplicate', async (req, res) =>
  res.status(201).json({ success: true, data: await duplicateJob(actor(req), idParam(req)) }),
);
jobManagementRoutes.post('/recruiters/jobs/:id/recalculate-matches', async (req, res) => {
  const task = await transaction(async (client) => {
    const job = await client.job.findUnique({ where: { id: idParam(req) } });
    assert(
      job && job.status === 'PUBLISHED' && job.deadline > new Date(),
      409,
      'JOB_NOT_ACTIVE',
      'Only active jobs can recalculate matches.',
    );
    await verifiedRecruiter(actor(req), job.companyId, client);
    await discoveryJob(actor(req), job.id, client);
    return queueMatching(client, job.id, actor(req).id);
  });
  res
    .status(202)
    .json({
      success: true,
      data: { taskId: task.jobId, revision: task.revision, status: task.status },
    });
});
