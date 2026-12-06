// 1. Discovery always requires a specific authorized published vacancy.
import { Router } from 'express';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { idParam, paginationSchema, pagination } from '../../utils/http.js';
import * as service from './matching.service.js';

export const matchingRoutes = Router();
matchingRoutes.use(authenticate);
matchingRoutes.get('/jobs', authorize('CANDIDATE'), async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  const result = await service.candidateMatches(actor(req).id, page, limit);
  res.json({
    success: true,
    data: result.rows,
    poolLimit: result.poolLimit,
    pagination: pagination(page, limit, result.total),
  });
});
matchingRoutes.get('/jobs/:id/candidates', authorize('RECRUITER'), async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  const result = await service.discoverCandidates(actor(req), idParam(req), page, limit);
  res.json({
    success: true,
    data: result.rows,
    poolLimit: result.poolLimit,
    pagination: pagination(page, limit, result.total),
  });
});
