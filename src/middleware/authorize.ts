// 1. Account roles and verified email checks are independent of company permissions.
import type { Role } from '@prisma/client';
import type { RequestHandler } from 'express';
import { actor } from './authenticate.js';
import { assert } from '../utils/errors.js';

export function authorize(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    const current = actor(req);
    assert(
      roles.includes(current.role),
      403,
      'FORBIDDEN',
      'This account cannot perform that operation.',
    );
    next();
  };
}

export const verifiedEmail: RequestHandler = (req, _res, next) => {
  assert(actor(req).emailVerified, 403, 'EMAIL_UNVERIFIED', 'Verify your email first.');
  next();
};
