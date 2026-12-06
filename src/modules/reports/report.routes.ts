// 1. Abuse reports authorize the target before creating an investigation record.
import { Router } from 'express';
import { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { idParam, paginationSchema } from '../../utils/http.js';
import { assert } from '../../utils/errors.js';
import { conversationAccess } from '../conversations/conversation.service.js';

export const reportRoutes = Router();
reportRoutes.use(authenticate);
reportRoutes.post(
  '/',
  validate(
    z
      .object({
        targetType: z.enum(['JOB', 'MESSAGE']),
        targetId: z.string().uuid(),
        reason: z.enum([
          'FAKE_JOB',
          'MISLEADING_DESCRIPTION',
          'PAYMENT_REQUEST',
          'SPAM',
          'DISCRIMINATORY_CONTENT',
          'INAPPROPRIATE_CONTENT',
          'SUSPICIOUS_COMPANY',
          'OTHER',
        ]),
        details: z.string().trim().min(10).max(5000),
      })
      .strict(),
  ),
  async (req, res) => {
    const current = actor(req);
    if (req.body.targetType === 'JOB') {
      assert(
        await database.job.findFirst({
          where: {
            id: req.body.targetId,
            status: 'PUBLISHED',
            company: { verification: 'VERIFIED' },
          },
        }),
        404,
        'NOT_FOUND',
        'Job not found.',
      );
    } else {
      const message = await database.message.findUnique({ where: { id: req.body.targetId } });
      assert(message, 404, 'NOT_FOUND', 'Message not found.');
      await conversationAccess(current, message.conversationId);
    }
    const recent = await database.report.count({
      where: { reporterId: current.id, createdAt: { gt: new Date(Date.now() - 3600000) } },
    });
    assert(recent < 10, 429, 'REPORT_RATE_LIMIT', 'Too many reports. Try again later.');
    res.status(201).json({
      success: true,
      data: await database.report.create({ data: { reporterId: current.id, ...req.body } }),
    });
  },
);
reportRoutes.get('/mine', async (req, res) => {
  res.json({
    success: true,
    data: await database.report.findMany({
      where: { reporterId: actor(req).id },
      take: 100,
      orderBy: { createdAt: 'desc' },
    }),
  });
});
reportRoutes.get('/', authorize('ADMIN'), async (req, res) => {
  const { page, limit } = paginationSchema.parse(req.query);
  res.json({
    success: true,
    data: await database.report.findMany({
      take: limit,
      skip: (page - 1) * limit,
      orderBy: { createdAt: 'desc' },
    }),
  });
});

// 2. Administrators can inspect only the reported item, with a durable audit record.
reportRoutes.get('/:id/evidence', authorize('ADMIN'), async (req, res) => {
  const data = await transaction(async (client) => {
    const report = await client.report.findUnique({ where: { id: idParam(req) } });
    assert(report, 404, 'NOT_FOUND', 'Report not found.');
    await client.auditLog.create({
      data: { actorId: actor(req).id, action: 'REPORT_EVIDENCE_ACCESSED', resourceId: report.id },
    });
    return report.targetType === 'MESSAGE'
      ? client.message.findUnique({
          where: { id: report.targetId },
          select: { id: true, text: true, senderId: true, createdAt: true },
        })
      : client.job.findUnique({
          where: { id: report.targetId },
          select: { id: true, title: true, description: true, companyId: true },
        });
  });
  res.json({ success: true, data });
});
reportRoutes.patch(
  '/:id',
  authorize('ADMIN'),
  validate(
    z
      .object({
        status: z.enum(['INVESTIGATING', 'RESOLVED', 'DISMISSED']),
        resolution: z.string().trim().min(5).max(3000),
      })
      .strict(),
  ),
  async (req, res) => {
    const data = await transaction(async (client) => {
      const report = await client.report.update({
        where: { id: idParam(req) },
        data: { ...req.body, reviewedBy: actor(req).id },
      });
      await client.auditLog.create({
        data: {
          actorId: actor(req).id,
          action: `REPORT_${req.body.status}`,
          resourceId: report.id,
        },
      });
      return report;
    });
    res.json({ success: true, data });
  },
);
