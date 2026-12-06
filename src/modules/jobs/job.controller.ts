// 1. Job HTTP handlers delegate validated operations to business services.
import type { Request, Response } from 'express';
import { actor } from '../../middleware/authenticate.js';
import { idParam, pagination } from '../../utils/http.js';
import { searchSchema } from './job.schema.js';
import * as service from './job.service.js';

export async function search(req: Request, res: Response): Promise<void> {
  const query = searchSchema.parse(req.query);
  const result = await service.searchJobs(query);
  res.json({
    success: true,
    data: result.rows,
    pagination: pagination(query.page, query.limit, result.total),
  });
}

export async function create(req: Request, res: Response): Promise<void> {
  res.status(201).json({ success: true, data: await service.saveJob(actor(req), req.body) });
}

export async function update(req: Request, res: Response): Promise<void> {
  res.json({ success: true, data: await service.saveJob(actor(req), req.body, idParam(req)) });
}
