// ======================================================
// 1. Express application composition (no listener side effects)
// ======================================================
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import express from 'express';
import cors from 'cors';
import { allowedOrigins } from './config/origins.js';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import { database } from './config/database.js';
import { env } from './config/env.js';
import { errorHandler } from './middleware/error-handler.js';
import { authenticate, actor } from './middleware/authenticate.js';
import { AppError } from './utils/errors.js';
import { logger } from './utils/logger.js';
import { openapi } from './config/swagger.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { companyRoutes, recruiterRoutes } from './modules/companies/company.routes.js';
import { candidateRoutes } from './modules/candidates/candidate.routes.js';
import { skillRoutes, categoryRoutes } from './modules/skills/skills.routes.js';
import { jobManagementRoutes } from './modules/jobs/job-management.routes.js';
import { jobRoutes } from './modules/jobs/job.routes.js';
import { resumeRoutes } from './modules/resumes/resume.routes.js';
import { applicationRoutes } from './modules/applications/application.routes.js';
import { discoveryRoutes } from './modules/job-matching/discovery.routes.js';
import { applicantManagementRoutes } from './modules/applications/applicant-management.routes.js';
import { matchingRoutes } from './modules/job-matching/matching.routes.js';
import { invitationRoutes } from './modules/invitations/invitation.routes.js';
import { conversationRoutes } from './modules/conversations/conversation.routes.js';
import { googleRoutes } from './modules/integrations/google/google.routes.js';
import { interviewAiRoutes } from './modules/interviews/interview-ai.routes.js';
import { interviewManagementRoutes } from './modules/interviews/interview-management.routes.js';
import { interviewRoutes } from './modules/interviews/interview.routes.js';
import { notificationRoutes } from './modules/notifications/notification.routes.js';
import { adminRoutes } from './modules/admin/admin.routes.js';
import { analyticsRoutes } from './modules/analytics/analytics.routes.js';
import { subscriptionRoutes } from './modules/subscriptions/subscription.routes.js';
import { aiRoutes, coverLetterRoutes } from './modules/ai/ai.routes.js';
import { teamRoutes } from './modules/companies/team.routes.js';
import { teamAcceptanceRoutes } from './modules/companies/team-acceptance.routes.js';
import { preferenceRoutes } from './modules/job-search/preferences.routes.js';
import { reportRoutes } from './modules/reports/report.routes.js';
import { companyModuleRoutes } from './modules/companies/company-module.routes.js';
import { recruiterIdentityRoutes } from './modules/companies/recruiter-identity.routes.js';
import { attachmentRoutes } from './modules/conversations/attachment.routes.js';
import { brandingRoutes } from './modules/companies/branding.routes.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    res.setHeader('Cache-Control', 'no-store');
    const start = Date.now();
    res.on('finish', () =>
      logger.info(
        {
          requestId: req.requestId,
          method: req.method,
          status: res.statusCode,
          durationMs: Date.now() - start,
        },
        'HTTP request',
      ),
    );
    next();
  });
  app.use(helmet());
  app.use(
    cors({
      origin: allowedOrigins(),
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
    }),
  );
  app.use(express.json({ limit: '128kb' }));
  app.use(cookieParser());
  app.use(
    rateLimit({
      windowMs: 900000,
      limit: env.NODE_ENV === 'development' ? 3000 : 300,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (req, res) =>
        res.status(429).json({
          success: false,
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Try again later.',
            requestId: req.requestId,
          },
        }),
    }),
  );

  // ======================================================
  // 2. Liveness, readiness and interactive API documentation
  // ======================================================
  app.get('/health', (_req, res) => res.json({ success: true, data: { status: 'up' } }));
  app.get('/health/ready', async (req, res) => {
    try {
      await database.$queryRaw`SELECT 1`;
      res.json({ success: true, data: { database: 'connected' } });
    } catch {
      res.status(503).json({
        success: false,
        error: {
          code: 'DATABASE_UNAVAILABLE',
          message: 'Database unavailable.',
          requestId: req.requestId,
        },
      });
    }
  });
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));

  // ======================================================
  // 3. Modular recruitment API
  // ======================================================
  const api = express.Router();
  api.use(recruiterIdentityRoutes);
  api.use(attachmentRoutes);
  api.use('/integrations/google', googleRoutes);
  api.use(interviewManagementRoutes);
  api.use(interviewAiRoutes);
  api.use(jobManagementRoutes);
  api.use(discoveryRoutes);
  api.use(applicantManagementRoutes);
  api.use(companyModuleRoutes);
  api.use(brandingRoutes);
  api.use('/auth', authRoutes);
  api.use(teamAcceptanceRoutes);
  api.use(teamRoutes);
  api.use(preferenceRoutes);
  api.use('/companies', companyRoutes);
  api.use('/recruiters', recruiterRoutes);
  api.use('/candidates', candidateRoutes);
  api.use('/skills', skillRoutes);
  api.use('/categories', categoryRoutes);
  api.use('/jobs', jobRoutes);
  api.use('/resumes', resumeRoutes);
  api.use('/applications', applicationRoutes);
  api.use('/matches', matchingRoutes);
  api.use('/invitations', invitationRoutes);
  api.use('/conversations', conversationRoutes);
  api.use('/interviews', interviewRoutes);
  api.use('/notifications', notificationRoutes);
  api.use('/admin', adminRoutes);
  api.use('/analytics', analyticsRoutes);
  api.use('/subscriptions', subscriptionRoutes);
  api.use('/ai', aiRoutes);
  api.use('/cover-letters', coverLetterRoutes);
  api.use('/reports', reportRoutes);
  api.delete('/users/me', authenticate, async (req, res) => {
    const userId = actor(req).id;
    await database.$transaction(async (client) => {
      await client.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });
      await client.session.updateMany({ where: { userId }, data: { revokedAt: new Date() } });
      await client.candidateProfile.updateMany({
        where: { userId },
        data: { visibility: 'PRIVATE', openToWork: false },
      });
      await client.companyMembership.updateMany({ where: { userId }, data: { active: false } });
      await client.aiTask.updateMany({
        where: { userId },
        data: {
          status: 'FAILED',
          input: {},
          output: Prisma.DbNull,
          lockToken: null,
          lockedUntil: null,
          error: 'ACCOUNT_DEACTIVATED',
        },
      });
      await client.auditLog.create({
        data: { actorId: userId, action: 'ACCOUNT_DEACTIVATED', resourceId: userId },
      });
    });
    res.json({
      success: true,
      message:
        'Account deactivated. Historical application records are retained under the documented retention policy.',
      data: {},
    });
  });
  app.use(env.API_PREFIX, api);
  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Endpoint not found.')));
  app.use(errorHandler);
  return app;
}
