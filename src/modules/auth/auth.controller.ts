// 1. Controllers handle transport only; refresh credentials never enter response bodies.
import type { Response, Request } from 'express';
import { env } from '../../config/env.js';
import * as service from './auth.service.js';

export function setRefreshCookie(res: Response, token: string, csrfToken: string): void {
  res.cookie('refreshToken', token, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: `${env.API_PREFIX}/auth`,
    maxAge: env.REFRESH_TOKEN_EXPIRY_DAYS * 86400000,
  });
  // A readable, session-bound CSRF cookie restores sessions after a page reload.
  // It is not an authentication credential; the refresh token remains HttpOnly.
  res.cookie('remote_csrf', csrfToken, {
    httpOnly: false,
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: env.REFRESH_TOKEN_EXPIRY_DAYS * 86400000,
  });
}

export async function register(req: Request, res: Response): Promise<void> {
  await service.register(req.body);
  res.status(202).json({
    success: true,
    message: 'If eligible, an account verification email has been sent.',
    data: {},
  });
}

export async function login(req: Request, res: Response): Promise<void> {
  const result = await service.login(req.body.email, req.body.password);
  setRefreshCookie(res, result.refreshToken, result.csrfToken);
  res.json({
    success: true,
    data: { accessToken: result.accessToken, csrfToken: result.csrfToken, user: result.user },
  });
}
