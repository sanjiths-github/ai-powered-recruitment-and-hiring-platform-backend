// 1. Dashboard metrics come directly from authorized persisted records.
import { Router } from 'express';
import { z } from 'zod';
import { database } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { candidateProfile, profileCompletion } from '../candidates/candidate.service.js';
import { authorizedApplicationWhere } from '../applications/applicant-policy.js';

export const analyticsRoutes = Router();
analyticsRoutes.use(authenticate);
analyticsRoutes.get('/recruiter', authorize('RECRUITER'), async (req, res) => {
  const userId = actor(req).id;
  const filters = z
    .object({ from: z.iso.datetime().optional(), to: z.iso.datetime().optional() })
    .parse(req.query);
  const createdAt = {
    gte: filters.from ? new Date(filters.from) : undefined,
    lte: filters.to ? new Date(filters.to) : undefined,
  };
  const company = { memberships: { some: { userId, active: true } } };
  const [jobs, applications, recentJobs, recentApplications, pendingInvitations] =
    await Promise.all([
      database.job.groupBy({ by: ['status'], where: { company, createdAt }, _count: true }),
      database.application.groupBy({
        by: ['status'],
        where: { AND: [authorizedApplicationWhere(actor(req)), { job: { company } }], createdAt },
        _count: true,
      }),
      database.job.findMany({
        where: { company, createdAt },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, title: true, status: true, createdAt: true },
      }),
      database.application.findMany({
        where: { AND: [authorizedApplicationWhere(actor(req)), { job: { company } }], createdAt },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, jobId: true, status: true, createdAt: true },
      }),
      database.invitation.count({
        where: { job: { company }, status: 'PENDING', expiresAt: { gt: new Date() } },
      }),
    ]);
  res.json({
    success: true,
    data: {
      jobsByStatus: jobs,
      applicationsByStatus: applications,
      totalJobs: jobs.reduce((sum, group) => sum + group._count, 0),
      totalApplications: applications.reduce((sum, group) => sum + group._count, 0),
      pendingInvitations,
      recentJobs,
      recentApplications,
    },
  });
});
analyticsRoutes.get('/candidate', authorize('CANDIDATE'), async (req, res) => {
  const userId = actor(req).id;
  const [
    profile,
    applications,
    upcomingInterviews,
    savedJobs,
    resumes,
    unreadNotifications,
    pendingInvitations,
  ] = await Promise.all([
    candidateProfile(userId),
    database.application.groupBy({ by: ['status'], where: { candidateId: userId }, _count: true }),
    database.interview.findMany({
      where: {
        application: { candidateId: userId },
        scheduledAt: { gt: new Date() },
        status: { in: ['SCHEDULED', 'PROPOSED', 'CONFIRMED'] },
      },
      orderBy: { scheduledAt: 'asc' },
      take: 10,
    }),
    database.savedJob.count({ where: { userId } }),
    database.resume.count({ where: { userId } }),
    database.notification.count({ where: { userId, readAt: null } }),
    database.invitation.count({
      where: { candidateId: userId, status: 'PENDING', expiresAt: { gt: new Date() } },
    }),
  ]);
  res.json({
    success: true,
    data: {
      profileCompletion: profileCompletion(profile),
      applicationsByStatus: applications,
      totalApplications: applications.reduce((sum, group) => sum + group._count, 0),
      upcomingInterviews,
      savedJobs,
      resumes,
      unreadNotifications,
      pendingInvitations,
    },
  });
});
