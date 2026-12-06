// 1. Access tokens identify a session; database state controls current authorization.
import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { database } from '../config/database.js';
import { env } from '../config/env.js';
import { AppError, assert } from '../utils/errors.js';
import type { Actor } from '../types/express.js';

export async function authenticateToken(token: string): Promise<Actor> {
  let claims: jwt.JwtPayload;
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: 'remote-saas',
      audience: 'remote-saas-api',
    });
    assert(typeof decoded !== 'string', 401, 'UNAUTHORIZED', 'Authentication required.');
    claims = decoded;
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'Your session is invalid or expired.');
  }
  assert(
    typeof claims.sid === 'string' && typeof claims.sub === 'string',
    401,
    'UNAUTHORIZED',
    'Invalid session.',
  );
  const session = await database.session.findUnique({
    where: { id: claims.sid },
    include: { user: true },
  });
  assert(
    session &&
      session.userId === claims.sub &&
      !session.revokedAt &&
      session.expiresAt > new Date(),
    401,
    'UNAUTHORIZED',
    'Session expired.',
  );
  assert(
    !session.user.suspendedAt && !session.user.deletedAt,
    403,
    'ACCOUNT_UNAVAILABLE',
    'Account unavailable.',
  );
  return {
    id: session.userId,
    role: session.user.role,
    sessionId: session.id,
    emailVerified: Boolean(session.user.emailVerifiedAt),
  };
}

export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const header = req.headers.authorization;
    assert(
      header && header.startsWith('Bearer '),
      401,
      'UNAUTHORIZED',
      'Bearer authentication required.',
    );
    req.actor = await authenticateToken(header.slice(7));
    next();
  } catch (error) {
    next(error);
  }
}

export function actor(req: Request): Actor {
  assert(req.actor, 401, 'UNAUTHORIZED', 'Authentication required.');
  return req.actor;
}
