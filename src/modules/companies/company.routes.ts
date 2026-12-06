// 1. Public company reads use approved projections; management requires explicit membership.
import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { database, transaction } from '../../config/database.js';
import { authenticate, actor } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { companyAccess } from '../../middleware/company-access.js';
import { validate } from '../../middleware/validate.js';
import { idParam, paginationSchema } from '../../utils/http.js';
import { assert } from '../../utils/errors.js';
import { companySchema, recruiterSchema } from './company.schema.js';
import { companyRepository } from './company.repository.js';
import * as service from './company.service.js';
import { recruiterDashboardRoutes } from '../analytics/recruiter-dashboard.routes.js';
import { updateCompanyProfile, publicCompanyProjection } from './company-profile.service.js';

export const companyRoutes = Router();
companyRoutes.get('/search', async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '';
  const data = await database.company.findMany({
    where: {
      verification: 'VERIFIED',
      name: { contains: q, mode: 'insensitive' },
      OR: [
        { details: { path: ['visibility'], equals: 'PUBLIC' } },
        { details: { path: ['visibility'], equals: Prisma.AnyNull } },
      ],
    },
    skip: (page - 1) * limit,
    take: limit,
  });
  res.json({ success: true, data: await Promise.all(data.map(publicCompanyProjection)) });
});
companyRoutes.get('/:slug', async (req, res) => {
  const data = await companyRepository.publicBySlug(String(req.params.slug));
  assert(data, 404, 'NOT_FOUND', 'Company not found.');
  res.json({ success: true, data });
});
companyRoutes.use(authenticate, authorize('RECRUITER'));
companyRoutes.post('/', validate(companySchema), async (req, res) => {
  res.status(201).json({ success: true, data: await service.createCompany(actor(req), req.body) });
});
companyRoutes.patch('/:id', validate(companySchema.partial()), async (req, res) => {
  const data = await updateCompanyProfile(actor(req), idParam(req), req.body);
  res.json({ success: true, data });
});
companyRoutes.get('/:id/memberships', async (req, res) => {
  const id = idParam(req);
  await companyAccess(actor(req), id);
  res.json({
    success: true,
    data: await database.companyMembership.findMany({
      where: { companyId: id },
      select: { id: true, userId: true, role: true, active: true },
    }),
  });
});
companyRoutes.post('/:id/verification', async (req, res) => {
  res
    .status(201)
    .json({ success: true, data: await service.submitVerification(actor(req), idParam(req)) });
});

export const recruiterRoutes = Router();
recruiterRoutes.use(authenticate, authorize('RECRUITER'));
recruiterRoutes.use(recruiterDashboardRoutes);
recruiterRoutes.get('/me', async (req, res) => {
  res.json({
    success: true,
    data: await database.recruiterProfile.findUnique({ where: { userId: actor(req).id } }),
  });
});
recruiterRoutes.patch('/me', validate(recruiterSchema), async (req, res) => {
  const { name, details, ...profile } = req.body;
  const previous = await database.recruiterProfile.findUniqueOrThrow({
    where: { userId: actor(req).id },
  });
  const data = await transaction(async (client) => {
    if (name) await client.user.update({ where: { id: actor(req).id }, data: { name } });
    return client.recruiterProfile.update({
      where: { userId: actor(req).id },
      data: {
        ...profile,
        approved: false,
        details: details ? { ...(previous.details as object), ...details } : undefined,
      },
    });
  });
  res.json({
    success: true,
    data,
  });
});
recruiterRoutes.get('/me/onboarding', async (req, res) => {
  res.json({ success: true, data: await service.onboarding(actor(req)) });
});
