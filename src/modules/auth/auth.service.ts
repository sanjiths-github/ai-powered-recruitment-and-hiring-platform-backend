// 1. Password hashing and credential helpers.
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { User } from '@prisma/client';
import type { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { env } from '../../config/env.js';
import { assert, AppError } from '../../utils/errors.js';
import { hash, opaqueToken } from '../../utils/crypto.js';
import { sendAccountEmail } from '../../infrastructure/email/mail.js';
import { authRepository } from './auth.repository.js';
import type { registerSchema } from './auth.schema.js';

function accessToken(userId: string, sessionId: string): string {
  return jwt.sign({ sid: sessionId }, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    subject: userId,
    issuer: 'remote-saas',
    audience: 'remote-saas-api',
    expiresIn: env.JWT_ACCESS_EXPIRY_SECONDS,
  });
}

async function issueAccountToken(user: User, purpose: string): Promise<void> {
  const token = opaqueToken();
  await database.accountToken.create({
    data: {
      userId: user.id,
      purpose,
      tokenHash: hash(token),
      expiresAt: new Date(Date.now() + (purpose === 'VERIFY_EMAIL' ? 86400000 : 900000)),
    },
  });
  await sendAccountEmail(user.email, purpose, token);
}

// 2. Register atomically; duplicate registration has the same public response.
export async function register(input: z.infer<typeof registerSchema>): Promise<void> {
  const existing = await authRepository.byEmail(input.email);
  if (existing) {
    return;
  }
  const passwordHash = await bcrypt.hash(input.password, 12);
  let user: User;
  try {
    user = await database.user.create({
      data: {
        email: input.email,
        name: input.name,
        role: input.role,
        passwordHash,
        ...(input.role === 'CANDIDATE'
          ? { candidate: { create: {} } }
          : { recruiter: { create: {} } }),
      },
    });
  } catch {
    if (await authRepository.byEmail(input.email)) {
      return;
    }
    throw new AppError(503, 'REGISTRATION_UNAVAILABLE', 'Please try again later.');
  }
  await issueAccountToken(user, 'VERIFY_EMAIL');
}

export async function login(email: string, password: string) {
  const user = await authRepository.byEmail(email);
  // A fixed dummy hash performs the same expensive comparison for unknown accounts.
  const valid = await bcrypt.compare(
    password,
    user?.passwordHash ?? '$2b$12$C6UzMDM.H6dfI/f/IKcEe.7z1xwD7YI7F6Smp9H4D5g7Cwz9KflWe',
  );
  assert(
    user && valid && !user.suspendedAt && !user.deletedAt,
    401,
    'INVALID_CREDENTIALS',
    'Invalid email or password.',
  );
  const refreshToken = opaqueToken();
  const csrfToken = opaqueToken();
  const session = await database.session.create({
    data: {
      userId: user.id,
      refreshHash: hash(refreshToken),
      csrfHash: hash(csrfToken),
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_EXPIRY_DAYS * 86400000),
    },
  });
  return {
    accessToken: accessToken(user.id, session.id),
    refreshToken,
    csrfToken,
    user: await authRepository.current(user.id),
  };
}

// 3. Rotate with compare-and-swap. A consumed token revokes its session family.
export async function refresh(refreshToken: string, csrfToken: string) {
  const oldHash = hash(refreshToken);
  const consumed = await database.consumedRefreshToken.findUnique({ where: { hash: oldHash } });
  if (consumed) {
    await database.session.update({
      where: { id: consumed.sessionId },
      data: { revokedAt: new Date() },
    });
    throw new AppError(401, 'TOKEN_REUSED', 'Sign in again.');
  }
  const replacement = opaqueToken();
  const newCsrfToken = opaqueToken();
  const session = await transaction(async (client) => {
    const current = await client.session.findUnique({
      where: { refreshHash: oldHash },
      include: { user: true },
    });
    assert(
      current && !current.revokedAt && current.expiresAt > new Date(),
      401,
      'UNAUTHORIZED',
      'Sign in again.',
    );
    assert(current.csrfHash === hash(csrfToken), 403, 'CSRF_REJECTED', 'Invalid CSRF token.');
    assert(
      !current.user.suspendedAt && !current.user.deletedAt,
      403,
      'ACCOUNT_UNAVAILABLE',
      'Account unavailable.',
    );
    await client.consumedRefreshToken.create({ data: { hash: oldHash, sessionId: current.id } });
    await client.session.update({
      where: { id: current.id },
      data: { refreshHash: hash(replacement), csrfHash: hash(newCsrfToken) },
    });
    return current;
  });
  return {
    accessToken: accessToken(session.userId, session.id),
    refreshToken: replacement,
    csrfToken: newCsrfToken,
  };
}

// 4. Single-use account tokens are consumed in the same transaction as changes.
export async function consumeToken(
  token: string,
  purpose: string,
  password?: string,
): Promise<void> {
  const passwordHash = password ? await bcrypt.hash(password, 12) : undefined;
  await transaction(async (client) => {
    const record = await client.accountToken.findUnique({ where: { tokenHash: hash(token) } });
    assert(
      record && record.purpose === purpose && record.expiresAt > new Date(),
      400,
      'INVALID_TOKEN',
      'Token is invalid or expired.',
    );
    await client.accountToken.delete({ where: { id: record.id } });
    await client.user.update({
      where: { id: record.userId },
      data: purpose === 'VERIFY_EMAIL' ? { emailVerifiedAt: new Date() } : { passwordHash },
    });
    if (passwordHash) {
      await client.session.updateMany({
        where: { userId: record.userId },
        data: { revokedAt: new Date() },
      });
      await client.accountToken.deleteMany({ where: { userId: record.userId, purpose } });
    }
  });
}

export async function requestAccountEmail(email: string, purpose: string): Promise<void> {
  const user = await authRepository.byEmail(email);
  if (user && !user.deletedAt && !user.suspendedAt) {
    await issueAccountToken(user, purpose);
  }
}

export async function changePassword(
  userId: string,
  currentPassword: string,
  password: string,
): Promise<void> {
  const user = await database.user.findUniqueOrThrow({ where: { id: userId } });
  assert(
    await bcrypt.compare(currentPassword, user.passwordHash),
    401,
    'INVALID_CREDENTIALS',
    'Invalid current password.',
  );
  const passwordHash = await bcrypt.hash(password, 12);
  await transaction(async (client) => {
    await client.user.update({ where: { id: userId }, data: { passwordHash } });
    await client.session.updateMany({ where: { userId }, data: { revokedAt: new Date() } });
  });
}
