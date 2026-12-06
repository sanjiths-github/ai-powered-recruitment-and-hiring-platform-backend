import { Router } from 'express';
import { database } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { idParam } from '../../utils/http.js';
import {assert} from '../../utils/errors.js';
import { discoveryQuery, invitationQuery } from './discovery.schema.js';
import { listDiscovery } from './discovery.service.js';
import { discoveryMatchAccess, projectDiscovery, matchSourceKey } from './discovery-projection.js';
import { listInvitations, changeInvitation } from '../invitations/invitation.service.js';

export const discoveryRoutes = Router();
discoveryRoutes.use(
  ['/recruiters/candidate-matches', '/recruiters/invitations'],
  authenticate,
  authorize('RECRUITER'),
);
// 1. Reads only retrieve stored results. Explicit recalculation uses the existing durable job task.
discoveryRoutes.get('/recruiters/candidate-matches', async (req, res) =>
  res.json({
    success: true,
    data: await listDiscovery(actor(req), discoveryQuery.parse(req.query)),
  }),
);
discoveryRoutes.get('/recruiters/candidate-matches/:id', async (req, res) => {
  const row = await discoveryMatchAccess(actor(req), idParam(req));
  if(req.query.companyId)assert(row.job.companyId===String(req.query.companyId),404,'NOT_FOUND','This match is not in the selected workspace.');
  const [invitation, application, tasks] = await Promise.all([
    database.invitation.findUnique({
      where: { candidateId_jobId: { candidateId: row.candidateId, jobId: row.jobId } },
      select: { id: true, status: true, expiresAt: true },
    }),
    database.application.findUnique({
      where: { candidateId_jobId: { candidateId: row.candidateId, jobId: row.jobId } },
      select: { id: true, status: true, conversation: { select: { id: true } } },
    }),
    database.aiTask.findMany({
      where: { userId: actor(req).id, input: { path: ['matchId'], equals: row.id } },
      select: {
        id: true,
        kind: true,
        status: true,
        output: true,
        error: true,
        createdAt: true,
        input: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 12,
    }),
  ]);
  res.json({
    success: true,
    data: {
      ...projectDiscovery(row, invitation ?? undefined, application ?? undefined),
      tasks: tasks.map(({ input, ...task }) => ({
        ...task,
        outdated: (input as { fingerprint?: string }).fingerprint !== matchSourceKey(row),
      })),
    },
  });
});
discoveryRoutes.get('/recruiters/invitations', async (req, res) =>
  res.json({
    success: true,
    data: await listInvitations(actor(req), invitationQuery.parse(req.query)),
  }),
);
for (const action of ['cancel', 'resend'] as const)
  discoveryRoutes.post(`/recruiters/invitations/:id/${action}`, async (req, res) =>
    res.json({ success: true, data: await changeInvitation(actor(req), idParam(req), action) }),
  );
