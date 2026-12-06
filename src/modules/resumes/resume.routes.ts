// 1. Resumes are private API resources; storage is never mounted as static content.
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { database } from '../../config/database.js';
import { env } from '../../config/env.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { idParam } from '../../utils/http.js';
import { privatePath } from '../../infrastructure/storage/private-storage.js';
import * as service from './resume.service.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_RESUME_SIZE_MB * 1024 * 1024, files: 1, fields: 0 },
});
export const resumeRoutes = Router();
resumeRoutes.use(authenticate);
resumeRoutes.get('/:id/download', async (req, res) => {
  const resume = await service.authorizedResume(actor(req), idParam(req));
  res.setHeader('Cache-Control', 'private, no-store');
  res.download(privatePath(resume.storageKey), 'resume.pdf');
});
resumeRoutes.use(authorize('CANDIDATE'));
resumeRoutes.post('/', upload.single('file'), async (req, res) => {
  res
    .status(201)
    .json({ success: true, data: await service.uploadResume(actor(req).id, req.file) });
});
resumeRoutes.get('/', async (req, res) => {
  res.json({
    success: true,
    data: await database.resume.findMany({
      where: { userId: actor(req).id },
      select: { id: true, name: true, sha256: true, size: true, createdAt: true },
      take: 100,
    }),
  });
});
resumeRoutes.patch(
  '/:id',
  validate(z.object({ name: z.string().trim().min(1).max(150) }).strict()),
  async (req, res) => {
    const result = await database.resume.updateMany({
      where: { id: idParam(req), userId: actor(req).id },
      data: { name: req.body.name },
    });
    res.json({ success: true, data: { updated: result.count } });
  },
);
resumeRoutes.delete('/:id', async (req, res) => {
  await service.deleteResume(actor(req).id, idParam(req));
  res.json({ success: true, data: {} });
});
