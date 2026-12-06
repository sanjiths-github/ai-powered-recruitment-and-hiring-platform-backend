// 1. Only named, validated recruitment tasks are exposed; there is no unrestricted prompt route.
import { Router } from 'express';
import { z } from 'zod';
import { database } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { idParam } from '../../utils/http.js';
import { aiRequestSchema } from './ai.schema.js';
import { enqueueAiTask, taskByOwner } from './ai.service.js';
import { searchSchema } from '../jobs/job.schema.js';
import { searchJobs } from '../jobs/job.service.js';
import { assert } from '../../utils/errors.js';
import { companyAccess } from '../../middleware/company-access.js';
import { taskPolicy } from './task-policy.js';
import { ollama } from './providers/ollama.provider.js';

export const aiRoutes = Router();
aiRoutes.use(authenticate);
aiRoutes.get('/capabilities', async (_req, res) => {
  const health = await ollama.inventory();
  res.json({
    success: true,
    data: {
      ...health,
      provider: 'Ollama',
      tasks: aiRequestSchema.options
        .map((option) => option.shape.kind.value)
        .map((kind) => ({
          kind,
          ...taskPolicy(kind),
          installed: health.models.some((model) => model.name === taskPolicy(kind).model),
        })),
      note: 'Model availability depends on your local Ollama installation. Configured task models are server-controlled.',
    },
  });
});
aiRoutes.get('/tasks/latest-company-description', authorize('RECRUITER'), async (req, res) => {
  const companyId = z.string().uuid().parse(req.query.companyId);
  await companyAccess(actor(req), companyId);
  const task = await database.aiTask.findFirst({
    where: {
      userId: actor(req).id,
      kind: 'COMPANY_DESCRIPTION',
      input: { path: ['billingCompanyId'], equals: companyId },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      kind: true,
      status: true,
      error: true,
      output: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  res.json({ success: true, data: task });
});
aiRoutes.post('/tasks', validate(aiRequestSchema), async (req, res) => {
  const task = await enqueueAiTask(actor(req), req.body);
  res.status(202).json({
    success: true,
    message: 'AI processing task created.',
    data: { taskId: task.id, status: task.status },
  });
});
aiRoutes.get('/tasks/:id', async (req, res) => {
  res.json({ success: true, data: await taskByOwner(actor(req).id, idParam(req)) });
});
aiRoutes.get('/tasks/:id/search-results', async (req, res) => {
  const task = await taskByOwner(actor(req).id, idParam(req));
  assert(
    task.kind === 'SEARCH_FILTERS' && task.status === 'COMPLETED' && task.output,
    409,
    'TASK_NOT_READY',
    'A completed search interpretation is required.',
  );
  const output = task.output as { filters: Record<string, unknown> };
  const filters = Object.fromEntries(
    Object.entries(output.filters).filter(([, value]) => value !== null),
  );
  const query = searchSchema.parse({ ...filters, page: req.query.page, limit: req.query.limit });
  const result = await searchJobs(query);
  res.json({ success: true, data: result.rows, total: result.total });
});

export const coverLetterRoutes = Router();
coverLetterRoutes.use(authenticate, authorize('CANDIDATE'));
coverLetterRoutes.get('/', async (req, res) => {
  res.json({
    success: true,
    data: await database.coverLetter.findMany({
      where: { userId: actor(req).id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  });
});
coverLetterRoutes.patch(
  '/:id',
  validate(z.object({ text: z.string().max(15000) }).strict()),
  async (req, res) => {
    const data = await database.coverLetter.updateMany({
      where: { id: idParam(req), userId: actor(req).id },
      data: { text: req.body.text },
    });
    res.json({ success: true, data: { updated: data.count } });
  },
);
coverLetterRoutes.delete('/:id', async (req, res) => {
  await database.coverLetter.deleteMany({ where: { id: idParam(req), userId: actor(req).id } });
  res.json({ success: true, data: {} });
});
