// 1. Owner invitations bind a single-use credential to the intended recruiter's verified email.
import { Router } from 'express';
import { env } from '../../config/env.js';
import { validTeamInvitation } from './team-acceptance.routes.js';
import { z } from 'zod';
import { checkTeamCapacity } from './team-capacity.js';
import { emitCompanyEvent } from './company-profile.service.js';
import { transaction, database } from '../../config/database.js';
import { actor, authenticate } from '../../middleware/authenticate.js';
import { authorize, verifiedEmail } from '../../middleware/authorize.js';
import { companyAccess } from '../../middleware/company-access.js';
import { validate } from '../../middleware/validate.js';
import { idParam } from '../../utils/http.js';
import { assert, AppError } from '../../utils/errors.js';
import { hash, opaqueToken } from '../../utils/crypto.js';
import { sendAccountEmail } from '../../infrastructure/email/mail.js';

export const teamRoutes = Router();
teamRoutes.use(
  [
    '/companies/:id/invitations',
    '/company-invitations/accept',
    '/companies/:id/memberships/:membershipId',
  ],
  authenticate,
  authorize('RECRUITER'),
  verifiedEmail,
);
teamRoutes.get('/companies/:id/invitations', async (req, res) => {
  const companyId = idParam(req);
  await companyAccess(actor(req), companyId, false, database, ['OWNER', 'HIRING_MANAGER']);
  const rows = await database.companyInvitation.findMany({
    where: { companyId },
    select: {
      id: true,
      email: true,
      role: true,
      message: true,
      createdAt: true,
      expiresAt: true,
      acceptedAt: true,
      cancelledAt: true,
      emailStatus: true,
      emailSentAt: true,
      emailError: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  res.json({
    success: true,
    data: rows.map((row) => ({
      ...row,
      status: row.acceptedAt
        ? 'ACCEPTED'
        : row.cancelledAt
          ? 'CANCELLED'
          : row.expiresAt < new Date()
            ? 'EXPIRED'
            : 'PENDING',
    })),
  });
});
teamRoutes.post('/companies/:id/invitations/:invitationId/:action', async (req, res) => {
  const companyId = idParam(req);
  const action = z.enum(['resend', 'cancel']).parse(req.params.action);
  const token = opaqueToken();
  const row = await transaction(async (client) => {
    await companyAccess(actor(req), companyId, true, client, ['OWNER', 'HIRING_MANAGER']);
    const row = await client.companyInvitation.findFirst({
      where: { id: idParam(req, 'invitationId'), companyId },
    });
    assert(
      row && !row.acceptedAt && !row.cancelledAt,
      409,
      'INVITATION_CLOSED',
      'This invitation has already been accepted or cancelled.',
    );
    if (action === 'resend' && row.expiresAt < new Date())
      await checkTeamCapacity(companyId, client);
    if (action === 'resend') {
      const member = await client.companyMembership.findFirst({
        where: { companyId, active: true, user: { email: row.email } },
      });
      const duplicate = await client.companyInvitation.findFirst({
        where: {
          companyId,
          email: row.email,
          id: { not: row.id },
          acceptedAt: null,
          cancelledAt: null,
          expiresAt: { gt: new Date() },
        },
      });
      assert(
        !member && !duplicate,
        409,
        'DUPLICATE_TEAM_INVITATION',
        'This email already belongs to an active member or another pending invitation.',
      );
    }
    await client.companyInvitation.update({
      where: { id: row.id },
      data:
        action === 'cancel'
          ? { cancelledAt: new Date() }
          : { tokenHash: hash(token), expiresAt: new Date(Date.now() + 7 * 86400000) },
    });
    await client.auditLog.create({
      data: {
        actorId: actor(req).id,
        action: `COMPANY_INVITATION_${action.toUpperCase()}`,
        resourceId: row.id,
      },
    });
    await emitCompanyEvent(client, companyId, 'company:team-updated');
    return row;
  });
  if (action === 'resend') {
    const company = await database.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { name: true },
    });
    await deliverTeamInvitation(
      row.id,
      row.email,
      'COMPANY_INVITATION',
      token,
      `Company: ${company.name}\nRole: ${row.role}\n${row.message}`,
    );
  }
  res.json({ success: true, data: {} });
});
teamRoutes.delete('/companies/:id/memberships/:membershipId', async (req, res) => {
  await transaction(async (client) => {
    const companyId = idParam(req);
    await companyAccess(actor(req), companyId, true, client, ['OWNER', 'HIRING_MANAGER']);
    const member = await client.companyMembership.findFirst({
      where: { id: idParam(req, 'membershipId'), companyId },
    });
    assert(
      member && member.role !== 'OWNER',
      403,
      'OWNER_PROTECTED',
      'Owner memberships are protected.',
    );
    await client.companyMembership.update({
      where: { id: member.id },
      data: { active: false, removedAt: new Date() },
    });
    await client.auditLog.create({
      data: { actorId: actor(req).id, action: 'COMPANY_MEMBER_REMOVED', resourceId: member.id },
    });
    await emitCompanyEvent(
      client,
      companyId,
      'company:team-updated',
      { userId: member.userId, membershipStatus: 'REMOVED' },
      [member.userId],
    );
  });
  res.json({ success: true, data: {} });
});
teamRoutes.post(
  '/companies/:id/invitations',
  validate(
    z
      .object({
        email: z.string().email().toLowerCase(),
        role: z.enum(['HIRING_MANAGER', 'RECRUITER', 'VIEWER']),
        message: z.string().max(2000).optional(),
      })
      .strict(),
  ),
  async (req, res) => {
    const companyId = idParam(req);
    const token = opaqueToken();
    const data = await transaction(async (client) => {
      await companyAccess(actor(req), companyId, true, client, ['OWNER', 'HIRING_MANAGER']);
      const pending = await client.companyInvitation.count({
        where: { companyId, acceptedAt: null, cancelledAt: null, expiresAt: { gt: new Date() } },
      });
      assert(pending < 30, 429, 'TEAM_INVITATION_LIMIT', 'Too many outstanding team invitations.');
      await checkTeamCapacity(companyId, client);
      const existingMember = await client.companyMembership.findFirst({
        where: { companyId, active: true, user: { email: req.body.email } },
      });
      const existingInvite = await client.companyInvitation.findFirst({
        where: {
          companyId,
          email: req.body.email,
          acceptedAt: null,
          cancelledAt: null,
          expiresAt: { gt: new Date() },
        },
      });
      assert(
        !existingMember && !existingInvite,
        409,
        'DUPLICATE_TEAM_INVITATION',
        'This email already belongs to an active member or pending invitation.',
      );
      const invitation = await client.companyInvitation.create({
        data: {
          companyId,
          email: req.body.email,
          role: req.body.role,
          message: req.body.message ?? '',
          tokenHash: hash(token),
          expiresAt: new Date(Date.now() + 7 * 86400000),
        },
        select: { id: true, email: true, role: true, expiresAt: true },
      });
      await client.auditLog.create({
        data: { actorId: actor(req).id, action: 'COMPANY_TEAM_INVITED', resourceId: companyId },
      });
      await emitCompanyEvent(client, companyId, 'company:team-updated');
      return invitation;
    });
    const company = await database.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { name: true },
    });
    await deliverTeamInvitation(
      data.id,
      req.body.email,
      'COMPANY_INVITATION',
      token,
      `Company: ${company.name}\nRole: ${req.body.role}\n${req.body.message ?? ''}`,
    );
    res.status(201).json({ success: true, data });
  },
);
teamRoutes.post(
  '/company-invitations/accept',
  validate(z.object({ token: z.string().min(32).max(200) }).strict()),
  async (req, res) => {
    const data = await transaction(async (client) => {
      const invitation = await validTeamInvitation(req.body.token, client);
      const user = await client.user.findUniqueOrThrow({ where: { id: actor(req).id } });
      assert(
        invitation &&
          invitation.email === user.email &&
          !invitation.acceptedAt &&
          !invitation.cancelledAt &&
          invitation.expiresAt > new Date(),
        400,
        'INVALID_INVITATION',
        'Invitation is invalid, expired or addressed to another account.',
      );
      await checkTeamCapacity(invitation.companyId, client, false);
      const key = { userId: user.id, companyId: invitation.companyId };
      const existing = await client.companyMembership.findUnique({
        where: { userId_companyId: key },
      });
      assert(
        !existing?.active,
        409,
        'ALREADY_A_MEMBER',
        'This account already has an active membership.',
      );
      await client.companyInvitation.update({
        where: { id: invitation.id },
        data: { acceptedAt: new Date() },
      });
      await emitCompanyEvent(client, invitation.companyId, 'company:team-updated', {}, [user.id]);
      return client.companyMembership.upsert({
        where: { userId_companyId: key },
        create: { ...key, role: invitation.role },
        update: { active: true, removedAt: null, role: invitation.role },
      });
    });
    res.json({ success: true, data });
  },
);
teamRoutes.patch(
  '/companies/:id/memberships/:membershipId',
  validate(
    z
      .object({
        role: z.enum(['HIRING_MANAGER', 'RECRUITER', 'VIEWER']).optional(),
        active: z.boolean().optional(),
      })
      .strict(),
  ),
  async (req, res) => {
    const companyId = idParam(req);
    const membershipId = idParam(req, 'membershipId');
    await transaction(async (client) => {
      await companyAccess(actor(req), companyId, true, client, ['OWNER', 'HIRING_MANAGER']);
      const member = await client.companyMembership.findFirst({
        where: { id: membershipId, companyId },
      });
      assert(
        member && member.role !== 'OWNER' && !member.removedAt,
        403,
        'OWNER_PROTECTED',
        'Owner membership cannot be removed or downgraded through this endpoint.',
      );
      if (req.body.active && !member.active) await checkTeamCapacity(companyId, client);
      await client.companyMembership.update({ where: { id: member.id }, data: req.body });
      await emitCompanyEvent(
        client,
        companyId,
        'company:team-updated',
        {
          userId: member.userId,
          membershipStatus:
            req.body.active === false
              ? 'SUSPENDED'
              : req.body.active === true
                ? 'ACTIVE'
                : 'ROLE_UPDATED',
        },
        [member.userId],
      );
      await client.auditLog.create({
        data: {
          actorId: actor(req).id,
          action: 'COMPANY_MEMBERSHIP_UPDATED',
          resourceId: member.id,
        },
      });
    });
    res.json({ success: true, data: {} });
  },
);

// 3. Record transport acceptance honestly; SMTP failure leaves a resendable invitation.
async function deliverTeamInvitation(
  id: string,
  to: string,
  purpose: string,
  token: string,
  context: string,
) {
  await database.companyInvitation.update({
    where: { id },
    data: { emailStatus: 'SENDING', emailError: null },
  });
  try {
    await sendAccountEmail(to, purpose, token, context);
    await database.companyInvitation.update({
      where: { id },
      data: {
        emailStatus: env.EMAIL_PROVIDER === 'mock' ? 'MOCK_SAVED' : 'SENT',
        emailSentAt: new Date(),
        emailError: null,
      },
    });
  } catch {
    await database.companyInvitation.update({
      where: { id },
      data: { emailStatus: 'FAILED', emailError: 'SMTP_DELIVERY_FAILED' },
    });
    throw new AppError(
      503,
      'INVITATION_EMAIL_FAILED',
      'Invitation saved, but email delivery failed. Check SMTP and resend the invitation.',
    );
  }
  await transaction(async (client) => {
    const row = await client.companyInvitation.findUniqueOrThrow({ where: { id } });
    await emitCompanyEvent(client, row.companyId, 'company:team-updated');
  });
}
