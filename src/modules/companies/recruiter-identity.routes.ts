import { recruiterIdentityProfileSchema } from './recruiter-identity.schema.js';
import { Router } from 'express';
import { z } from 'zod';
import path from 'node:path';
import { database, transaction } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { companyAccess } from '../../middleware/company-access.js';
import { assert } from '../../utils/errors.js';
import { env } from '../../config/env.js';
import { reassignJob, handoverConversation } from '../jobs/job-assignment.service.js';

import { projectPublicRecruiter } from './recruiter-public.js';
const id = z.string().uuid();
export const recruiterIdentityRoutes = Router();
recruiterIdentityRoutes.get('/public/recruiters/:id', async (req, res) => {
  const userId = id.parse(req.params.id),
    companyId = id.parse(req.query.companyId);
  const member = await database.companyMembership.findFirst({
    where: {
      userId,
      companyId,
      active: true,
      removedAt: null,
      user: { suspendedAt: null, deletedAt: null },
      company: { verification: 'VERIFIED' },
    },
    include: { user: { include: { recruiter: true } }, company: { select: { name: true } } },
  });
  const profile = member && projectPublicRecruiter(member.user, companyId, member.professional);
  assert(profile, 404, 'NOT_FOUND', 'Public recruiter profile unavailable.');
  res.json({ success: true, data: { ...profile, companyName: member!.company.name } });
});
recruiterIdentityRoutes.get('/public/recruiters/:id/image/:kind', async (req, res) => {
  const userId = id.parse(req.params.id),
    companyId = id.parse(req.query.companyId);
  const kind = z.enum(['avatar', 'cover']).parse(req.params.kind);
  const member = await database.companyMembership.findFirst({
    where: {
      userId,
      companyId,
      active: true,
      removedAt: null,
      user: { suspendedAt: null, deletedAt: null },
      company: { verification: 'VERIFIED' },
    },
    include: { user: { include: { recruiter: true } } },
  });
  const projected = member && projectPublicRecruiter(member.user, companyId, member.professional);
  const asset = (
    member?.user.recruiter?.details as Record<string, { key: string; type: string }> | undefined
  )?.[kind];
  assert(
    projected && kind in projected && asset && /^[a-f0-9-]{36}\.asset$/.test(asset.key),
    404,
    'NOT_FOUND',
    'Image unavailable.',
  );
  res
    .type(asset.type)
    .set('Cache-Control', 'no-store')
    .sendFile(path.resolve(env.STORAGE_PATH, 'branding', asset.key));
});
recruiterIdentityRoutes.use(
  [
    '/recruiters/me/profile',
    '/recruiters/jobs/:id/assignment',
    '/recruiters/conversations/:id/handover',
  ],
  authenticate,
  authorize('RECRUITER'),
);
recruiterIdentityRoutes.get('/recruiters/me/profile', async (req, res) => {
  const companyId = id.parse(req.query.companyId),
    current = actor(req);
  const membership = await companyAccess(current, companyId);
  const user = await database.user.findUniqueOrThrow({
    where: { id: current.id },
    include: { recruiter: true },
  });
  res.json({
    success: true,
    data: {
      name: user.name,
      profile: user.recruiter,
      membership: {
        companyId,
        companyName: membership.company.name,
        role: membership.role,
        joinedAt: membership.createdAt,
        professional: membership.professional,
      },
    },
  });
});
recruiterIdentityRoutes.patch('/recruiters/me/profile', async (req, res) => {
  const input = recruiterIdentityProfileSchema.parse(req.body),
    current = actor(req);
  await transaction(async (tx) => {
    await companyAccess(current, input.companyId, false, tx);
    const previous = await tx.recruiterProfile.findUniqueOrThrow({ where: { userId: current.id } });
    await tx.user.update({ where: { id: current.id }, data: { name: input.name } });
    await tx.recruiterProfile.update({
      where: { userId: current.id },
      data: {
        biography: input.biography,
        experienceYears: input.experienceYears,
        specialization: input.specialization,
        details: {
          ...(previous.details as object),
          headline: input.headline,
          recruitmentYears: input.recruitmentYears,
          location: input.location,
          linkedin: input.linkedin,
          publicFields: input.publicFields,
        },
      },
    });
    await tx.companyMembership.update({
      where: { userId_companyId: { userId: current.id, companyId: input.companyId } },
      data: { professional: { designation: input.designation } },
    });
    await tx.auditLog.create({
      data: { actorId: current.id, action: 'RECRUITER_PROFILE_UPDATED', resourceId: current.id },
    });
  });
  res.json({ success: true, data: { saved: true } });
});
recruiterIdentityRoutes.post('/recruiters/jobs/:id/assignment', async (req, res) => {
  const input = z
    .object({ recruiterId: id, reason: z.string().trim().min(5).max(1000) })
    .strict()
    .parse(req.body);
  res.json({
    success: true,
    data: await reassignJob(actor(req), id.parse(req.params.id), input.recruiterId, input.reason),
  });
});
recruiterIdentityRoutes.get('/recruiters/jobs/:id/assignment', async (req, res) => {
  const job = await database.job.findUnique({ where: { id: id.parse(req.params.id) } });
  assert(job, 404, 'NOT_FOUND', 'Job not found.');
  await companyAccess(actor(req), job.companyId, true, database, ['OWNER', 'HIRING_MANAGER']);
  const members = await database.companyMembership.findMany({
    where: {
      companyId: job.companyId,
      active: true,
      removedAt: null,
      role: { not: 'VIEWER' },
      user: { deletedAt: null, suspendedAt: null },
    },
    select: { userId: true, user: { select: { name: true } } },
  });
  const conversations = await database.conversation.findMany({
    where: { application: { jobId: job.id } },
    select: {
      id: true,
      epoch: true,
      assignedRecruiterId: true,
      application: { select: { candidate: { select: { name: true } } } },
    },
  });
  res.json({
    success: true,
    data: {
      members,
      conversations,
      history: await database.jobAssignment.findMany({
        where: { jobId: job.id },
        orderBy: { createdAt: 'desc' },
      }),
    },
  });
});
recruiterIdentityRoutes.post('/recruiters/conversations/:id/handover', async (req, res) => {
  const input = z
    .object({
      reason: z.string().trim().min(10).max(1000),
      confirmHistoryTransfer: z.literal(true),
    })
    .strict()
    .parse(req.body);
  res.json({
    success: true,
    data: await handoverConversation(actor(req), id.parse(req.params.id), input.reason),
  });
});

recruiterIdentityRoutes.get(
  '/recruiters/:id/avatar',
  authenticate,
  authorize('RECRUITER'),
  async (req, res, next) => {
    // Preserve the existing /recruiters/me/avatar route handled by branding storage.
    if (req.params.id === 'me') return next();
    const companyId = id.parse(req.query.companyId);
    await companyAccess(actor(req), companyId);
    const member = await database.companyMembership.findFirst({
      where: {
        userId: id.parse(req.params.id),
        companyId,
        active: true,
        removedAt: null,
        user: { deletedAt: null, suspendedAt: null },
      },
      include: { user: { include: { recruiter: true } } },
    });
    const asset = (
      member?.user.recruiter?.details as { avatar?: { key: string; type: string } } | undefined
    )?.avatar;
    assert(
      asset && /^[a-f0-9-]{36}\.asset$/.test(asset.key),
      404,
      'NOT_FOUND',
      'Image unavailable.',
    );
    res
      .type(asset.type)
      .set('Cache-Control', 'private, no-store')
      .sendFile(path.resolve(env.STORAGE_PATH, 'branding', asset.key));
  },
);
