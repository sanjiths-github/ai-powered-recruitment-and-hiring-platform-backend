// 1. Candidate-owned response contracts never create an application automatically.
import { Router } from 'express';
import { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { idParam } from '../../utils/http.js';
import { assert } from '../../utils/errors.js';
import { notify } from '../../infrastructure/queue/events.js';
import { emitCompanyEvent } from '../companies/company-profile.service.js';
import { invitationInput } from '../job-matching/discovery.schema.js';
import { inviteCandidate } from './invitation.service.js';
export const invitationRoutes = Router();
invitationRoutes.use(authenticate);
invitationRoutes.get('/:id', authorize('CANDIDATE'), async (req, res) => {
  const row = await database.invitation.findFirst({
    where: { id: idParam(req), candidateId: actor(req).id },
    select: {
      id: true,
      jobId: true,
      message: true,
      status: true,
      expiresAt: true,
      job: { select: { title: true, company: { select: { name: true } } } },
    },
  });
  assert(row, 404, 'NOT_FOUND', 'Invitation not found.');
  res.json({
    success: true,
    data: {
      ...row,
      status: row.status === 'PENDING' && row.expiresAt <= new Date() ? 'EXPIRED' : row.status,
    },
  });
});
invitationRoutes.post('/', authorize('RECRUITER'), async (req, res) =>
  res
    .status(201)
    .json({
      success: true,
      data: await inviteCandidate(actor(req), invitationInput.parse(req.body)),
    }),
);
invitationRoutes.get('/', async (req, res) => {
  const current = actor(req);
  const rows = await database.invitation.findMany({
    where:
      current.role === 'CANDIDATE'
        ? { candidateId: current.id }
        : {
            recruiterId: current.id,
            job: {
              company: {
                memberships: { some: { userId: current.id, active: true, removedAt: null } },
              },
            },
          },
    select: {
      id: true,
      jobId: true,
      message: true,
      status: true,
      expiresAt: true,
      createdAt: true,
      job: { select: { title: true, company: { select: { name: true } } } },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  res.json({
    success: true,
    data: rows.map((row) => ({
      ...row,
      status: row.status === 'PENDING' && row.expiresAt <= new Date() ? 'EXPIRED' : row.status,
    })),
  });
});
invitationRoutes.patch('/:id', authorize('CANDIDATE'), async (req, res) => {
  const input = z
    .object({ status: z.enum(['ACCEPTED', 'DECLINED']) })
    .strict()
    .parse(req.body);
  const result = await transaction(async (client) => {
    const invitation = await client.invitation.findFirst({
      where: { id: idParam(req), candidateId: actor(req).id },
      include: {
        job: {
          select: {
            companyId: true,
            status: true,
            deadline: true,
            company: { select: { verification: true } },
          },
        },
      },
    });
    assert(
      invitation && invitation.status === 'PENDING' && invitation.expiresAt > new Date(),
      409,
      'INVITATION_UNAVAILABLE',
      'Invitation is no longer pending.',
    );
    assert(
      input.status === 'DECLINED' ||
        (invitation.job.status === 'PUBLISHED' &&
          invitation.job.deadline > new Date() &&
          invitation.job.company.verification === 'VERIFIED'),
      409,
      'JOB_NOT_ACTIVE',
      'This vacancy is no longer accepting applications.',
    );
    const updated = await client.invitation.update({
      where: { id: invitation.id },
      data: { status: input.status },
    });
    await notify(client, invitation.recruiterId, 'invitation:responded', {
      invitationId: invitation.id,
      status: input.status,
    });
    await emitCompanyEvent(
      client,
      invitation.job.companyId,
      input.status === 'ACCEPTED' ? 'invitation:accepted' : 'invitation:declined',
      { invitationId: invitation.id, jobId: invitation.jobId },
    );
    return updated;
  });
  res.json({ success: true, data: result });
});
