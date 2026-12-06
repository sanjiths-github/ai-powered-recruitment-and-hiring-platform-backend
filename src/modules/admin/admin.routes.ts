// 1. Administrators manage approvals without automatic access to private recruitment content.
import { Router } from 'express';
import { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { idParam, paginationSchema, slugify } from '../../utils/http.js';
import { notifyCompany } from '../applications/application.service.js';
import { normalizeSkill } from '../skills/skills.service.js';

export const adminRoutes = Router();
adminRoutes.use(authenticate, authorize('ADMIN'));
adminRoutes.get('/users', async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  res.json({
    success: true,
    data: await database.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        suspendedAt: true,
        deletedAt: true,
        emailVerifiedAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: (page - 1) * limit,
    }),
  });
});
adminRoutes.patch(
  '/users/:id/suspension',
  validate(z.object({ suspended: z.boolean() }).strict()),
  async (req, res) => {
    const id = idParam(req);
    await transaction(async (client) => {
      await client.user.update({
        where: { id },
        data: { suspendedAt: req.body.suspended ? new Date() : null },
      });
      if (req.body.suspended)
        await client.session.updateMany({ where: { userId: id }, data: { revokedAt: new Date() } });
      await client.auditLog.create({
        data: {
          actorId: actor(req).id,
          action: req.body.suspended ? 'USER_SUSPENDED' : 'USER_REACTIVATED',
          resourceId: id,
        },
      });
    });
    res.json({ success: true, data: {} });
  },
);
adminRoutes.patch(
  '/recruiters/:id/approval',
  validate(z.object({ approved: z.boolean() }).strict()),
  async (req, res) => {
    await transaction(async (client) => {
      await client.recruiterProfile.update({
        where: { userId: idParam(req) },
        data: { approved: req.body.approved },
      });
      await client.auditLog.create({
        data: {
          actorId: actor(req).id,
          action: 'RECRUITER_APPROVAL_UPDATED',
          resourceId: idParam(req),
        },
      });
    });
    res.json({ success: true, data: {} });
  },
);
adminRoutes.get('/companies', async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  res.json({
    success: true,
    data: await database.company.findMany({
      include: { verifications: true },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: (page - 1) * limit,
    }),
  });
});
adminRoutes.patch(
  '/companies/:id/verification',
  validate(
    z
      .object({
        status: z.enum(['VERIFIED', 'REJECTED', 'SUSPENDED']),
        reason: z.string().min(3).max(2000),
      })
      .strict(),
  ),
  async (req, res) => {
    const id = idParam(req);
    await transaction(async (client) => {
      await client.company.update({ where: { id }, data: { verification: req.body.status } });
      await client.companyVerification.create({
        data: { companyId: id, reviewerId: actor(req).id, ...req.body },
      });
      if (req.body.status !== 'VERIFIED')
        await client.job.updateMany({
          where: { companyId: id, status: 'PUBLISHED' },
          data: { status: 'PAUSED', lastUpdatedById: actor(req).id },
        });
      await client.auditLog.create({
        data: { actorId: actor(req).id, action: `COMPANY_${req.body.status}`, resourceId: id },
      });
      await notifyCompany(client, id, 'company:verification-updated', {
        companyId: id,
        status: req.body.status,
      });
    });
    res.json({ success: true, data: {} });
  },
);

// 2. Taxonomy changes preserve references and record administrative actions.
adminRoutes.post(
  '/skills',
  validate(
    z
      .object({
        name: z.string().trim().min(1).max(100),
        category: z.string().max(100).default('TECHNOLOGY'),
        aliases: z.array(z.string().min(1).max(100)).max(30).default([]),
      })
      .strict(),
  ),
  async (req, res) => {
    const name = req.body.name as string;
    const data = await database.skill.create({
      data: {
        name,
        normalizedName: normalizeSkill(name),
        slug: slugify(name),
        category: req.body.category,
        aliases: {
          create: (req.body.aliases as string[]).map((alias) => ({
            normalizedName: normalizeSkill(alias),
          })),
        },
      },
    });
    res.status(201).json({ success: true, data });
  },
);
adminRoutes.patch(
  '/skills/:id',
  validate(z.object({ active: z.boolean() }).strict()),
  async (req, res) => {
    res.json({
      success: true,
      data: await database.skill.update({ where: { id: idParam(req) }, data: req.body }),
    });
  },
);
adminRoutes.post(
  '/categories',
  validate(
    z.object({ name: z.string().min(2).max(120), parentId: z.string().uuid().optional() }).strict(),
  ),
  async (req, res) => {
    res.status(201).json({
      success: true,
      data: await database.category.create({
        data: { ...req.body, slug: slugify(req.body.name) },
      }),
    });
  },
);
adminRoutes.get('/ai/tasks', async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  res.json({
    success: true,
    data: await database.aiTask.findMany({
      select: {
        id: true,
        userId: true,
        kind: true,
        status: true,
        attempts: true,
        error: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: (page - 1) * limit,
    }),
  });
});
adminRoutes.get('/audit', async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  res.json({
    success: true,
    data: await database.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: (page - 1) * limit,
    }),
  });
});
adminRoutes.get('/statistics', async (_req, res) => {
  const [
    candidates,
    recruiters,
    companies,
    publishedJobs,
    applications,
    messages,
    aiTasks,
    aiFailures,
    subscriptions,
  ] = await Promise.all([
    database.user.count({ where: { role: 'CANDIDATE', deletedAt: null } }),
    database.user.count({ where: { role: 'RECRUITER', deletedAt: null } }),
    database.company.count({ where: { verification: 'VERIFIED' } }),
    database.job.count({
      where: {
        status: 'PUBLISHED',
        deadline: { gt: new Date() },
        company: { verification: 'VERIFIED' },
      },
    }),
    database.application.count(),
    database.message.count(),
    database.aiTask.count(),
    database.aiTask.count({ where: { status: 'FAILED' } }),
    database.subscription.groupBy({ by: ['planId'], where: { active: true }, _count: true }),
  ]);
  res.json({
    success: true,
    data: {
      candidates,
      recruiters,
      verifiedCompanies: companies,
      publishedJobs,
      applications,
      messages,
      aiTasks,
      aiFailureRate: aiTasks ? aiFailures / aiTasks : 0,
      subscriptions,
    },
  });
});
