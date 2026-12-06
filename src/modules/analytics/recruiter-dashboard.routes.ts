// 1. All dashboard, activity and search reads require current company membership.
import { Router } from 'express';
import { z } from 'zod';
import { actor } from '../../middleware/authenticate.js';
import { companyAccess } from '../../middleware/company-access.js';
import { database } from '../../config/database.js';
import { recruiterDashboard } from './recruiter-dashboard.service.js';
import { privateConversationWhere } from '../conversations/conversation-policy.js';
import { authorizedApplicationWhere } from '../applications/applicant-policy.js';

export const recruiterDashboardRoutes = Router();
recruiterDashboardRoutes.get('/me/dashboard', async (req, res) => {
  const query = z
    .object({
      companyId: z.string().uuid(),
      status: z.enum(['PUBLISHED', 'DRAFT', 'PAUSED']).optional(),
    })
    .parse(req.query);
  res.json({
    success: true,
    data: await recruiterDashboard(actor(req), query.companyId, query.status),
  });
});
recruiterDashboardRoutes.get('/me/search', async (req, res) => {
  const { companyId, q } = z
    .object({ companyId: z.string().uuid(), q: z.string().trim().min(2).max(100) })
    .parse(req.query);
  const member = await companyAccess(actor(req), companyId);
  const profile = await database.recruiterProfile.findUniqueOrThrow({
    where: { userId: actor(req).id },
  });
  const discoverAllowed =
    actor(req).emailVerified &&
    profile.approved &&
    member.company.verification === 'VERIFIED' &&
    member.role !== 'VIEWER';
  const [jobs, applicants, candidates, conversations] = await Promise.all([
    database.job.findMany({
      where: { companyId, title: { contains: q, mode: 'insensitive' } },
      select: { id: true, title: true, status: true },
      take: 4,
    }),
    database.application.findMany({
      where: {
        AND: [authorizedApplicationWhere(actor(req)), { job: { companyId } }],
        candidate: { name: { contains: q, mode: 'insensitive' } },
      },
      select: { id: true, candidate: { select: { name: true } }, job: { select: { title: true } } },
      take: 4,
    }),
    discoverAllowed
      ? database.match.findMany({
          where: {
            job: {
              companyId,
              status: 'PUBLISHED',
              deadline: { gt: new Date() },
              company: { verification: 'VERIFIED' },
            },
            candidate: {
              blockedCompanies: { none: { companyId } },
              visibility: 'VERIFIED_RECRUITERS',
              openToWork: true,
              headline: { contains: q, mode: 'insensitive' },
              user: { deletedAt: null, suspendedAt: null, emailVerifiedAt: { not: null } },
            },
          },
          select: { candidateId: true, candidate: { select: { headline: true } } },
          distinct: ['candidateId'],
          take: 4,
        })
      : Promise.resolve([]),
    database.conversation.findMany({
      where: {
        ...privateConversationWhere(actor(req)),
        application: {
          AND: [authorizedApplicationWhere(actor(req))],
          job: { companyId },
          candidate: { name: { contains: q, mode: 'insensitive' } },
        },
      },
      select: { id: true, application: { select: { candidate: { select: { name: true } } } } },
      take: 4,
    }),
  ]);
  res.json({ success: true, data: { jobs, applicants, candidates, conversations } });
});
