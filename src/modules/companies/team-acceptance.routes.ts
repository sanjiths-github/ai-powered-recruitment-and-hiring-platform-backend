// 1. Public invitation inspection exposes only the company and email bound to a strong token.
import { Router } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { rateLimit } from 'express-rate-limit';
import { database, transaction, type Transaction } from '../../config/database.js';
import { passwordSchema } from '../auth/auth.schema.js';
import { hash } from '../../utils/crypto.js';
import { assert } from '../../utils/errors.js';
import { checkTeamCapacity } from './team-capacity.js';
import { emitCompanyEvent } from './company-profile.service.js';
import { env } from '../../config/env.js';
import path from 'node:path';

export const teamAcceptanceRoutes = Router();
teamAcceptanceRoutes.use('/company-invitations', rateLimit({ windowMs: 900000, limit: 100 }));
export async function validTeamInvitation(token: string, client: Transaction = database) {
  const row = await client.companyInvitation.findUnique({
    where: { tokenHash: hash(token) },
    include: { company: true },
  });
  assert(row, 404, 'INVALID_INVITATION', 'This invitation link is invalid.');
  assert(!row.cancelledAt, 409, 'INVITATION_CANCELLED', 'This invitation has been cancelled.');
  assert(!row.acceptedAt, 409, 'INVITATION_ACCEPTED', 'This invitation has already been accepted.');
  assert(
    row.expiresAt > new Date(),
    410,
    'INVITATION_EXPIRED',
    'This invitation has expired. Ask the company administrator to resend it.',
  );
  return row;
}
const tokenSchema = z.string().min(32).max(200);
teamAcceptanceRoutes.post('/company-invitations/inspect', async (req, res) => {
  const { token } = z.object({ token: tokenSchema }).strict().parse(req.body);
  const row = await validTeamInvitation(token);
  const user = await database.user.findUnique({
    where: { email: row.email },
    select: { id: true },
  });
  const details = row.company.details as { logo?: { key: string; type: string } };
  res.json({
    success: true,
    data: {
      companyName: row.company.name,
      companyId: row.companyId,
      email: row.email,
      role: row.role,
      expiresAt: row.expiresAt,
      existingAccount: Boolean(user),
      hasLogo: Boolean(details.logo),
    },
  });
});
teamAcceptanceRoutes.post('/company-invitations/logo', async (req, res) => {
  const row = await validTeamInvitation(tokenSchema.parse(req.body.token));
  const asset = (row.company.details as { logo?: { key: string; type: string } }).logo;
  assert(
    asset && /^[a-f0-9-]{36}\.asset$/.test(asset.key),
    404,
    'NOT_FOUND',
    'Company logo not found.',
  );
  res.type(asset.type).setHeader('Cache-Control', 'private, no-store');
  res.sendFile(path.resolve(env.STORAGE_PATH, 'branding', asset.key));
});

// 2. New accounts are created atomically with membership activation; an existing account must sign in.
teamAcceptanceRoutes.post('/company-invitations/register', async (req, res) => {
  const input = z
    .object({
      token: tokenSchema,
      name: z.string().trim().min(2).max(120),
      password: passwordSchema,
      confirmPassword: passwordSchema,
    })
    .strict()
    .refine((value) => value.password === value.confirmPassword, 'Passwords must match.')
    .parse(req.body);
  const passwordHash = await bcrypt.hash(input.password, 12);
  await transaction(async (client) => {
    const row = await validTeamInvitation(input.token, client);
    assert(
      !(await client.user.findUnique({ where: { email: row.email } })),
      409,
      'ACCOUNT_EXISTS',
      'An account already exists. Sign in to accept this invitation.',
    );
    await checkTeamCapacity(row.companyId, client, false);
    const user = await client.user.create({
      data: {
        name: input.name,
        email: row.email,
        passwordHash,
        role: 'RECRUITER',
        emailVerifiedAt: new Date(),
        recruiter: {
          create: {},
        },
        memberships: { create: { companyId: row.companyId, role: row.role } },
      },
    });
    const claimed = await client.companyInvitation.updateMany({
      where: { id: row.id, acceptedAt: null, cancelledAt: null, expiresAt: { gt: new Date() } },
      data: { acceptedAt: new Date() },
    });
    assert(
      claimed.count === 1,
      409,
      'INVITATION_CLOSED',
      'This invitation is no longer available.',
    );
    await client.auditLog.create({
      data: { actorId: user.id, action: 'COMPANY_INVITATION_ACCEPTED', resourceId: row.id },
    });
    await emitCompanyEvent(client, row.companyId, 'company:team-updated', {}, [user.id]);
  });
  res.status(201).json({ success: true, data: { accepted: true } });
});
