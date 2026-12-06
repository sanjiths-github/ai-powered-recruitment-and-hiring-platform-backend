// 1. Sensitive account endpoints have independent brute-force limits.
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { database } from '../../config/database.js';
import { env } from '../../config/env.js';
import { trustedOrigin } from '../../config/origins.js';
import { authenticate, actor } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { assert } from '../../utils/errors.js';
import * as schemas from './auth.schema.js';
import * as controller from './auth.controller.js';
import * as service from './auth.service.js';
import { authRepository } from './auth.repository.js';

export const authRoutes = Router();
// 2. Routine session/profile reads must not consume the credential attempt allowance.
// Local browser tabs and API testing share a loopback address, so development has more headroom.
authRoutes.use(
  ['/login', '/register', '/register/candidate', '/register/recruiter', '/verify-email',
    '/forgot-password', '/resend-verification', '/reset-password'],
  rateLimit({
    windowMs: 900000,
    limit: env.NODE_ENV === 'development' ? 300 : 30,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({
      success: false,
      error: {
        code: 'AUTH_RATE_LIMITED',
        message: 'Too many unsuccessful account attempts. Try again in 15 minutes.',
        requestId: req.requestId,
      },
    }),
  }),
);
authRoutes.post('/register', validate(schemas.registerSchema), controller.register);
for (const role of ['CANDIDATE', 'RECRUITER'] as const) {
  authRoutes.post(
    `/register/${role.toLowerCase()}`,
    validate(schemas.registerSchema.omit({ role: true })),
    async (req, res) => {
      await service.register({ ...req.body, role });
      res.status(202).json({
        success: true,
        message: 'If eligible, an account verification email has been sent.',
        data: {},
      });
    },
  );
}
authRoutes.post('/login', validate(schemas.loginSchema), controller.login);
authRoutes.post('/verify-email', validate(schemas.tokenSchema), async (req, res) => {
  await service.consumeToken(req.body.token, 'VERIFY_EMAIL');
  res.json({ success: true, message: 'Email verified.', data: {} });
});
for (const [endpoint, purpose] of [
  ['forgot-password', 'RESET_PASSWORD'],
  ['resend-verification', 'VERIFY_EMAIL'],
]) {
  authRoutes.post(`/${endpoint}`, validate(schemas.emailSchema), async (req, res) => {
    await service.requestAccountEmail(req.body.email, purpose);
    res
      .status(202)
      .json({ success: true, message: 'If eligible, an email has been sent.', data: {} });
  });
}
authRoutes.post('/reset-password', validate(schemas.resetSchema), async (req, res) => {
  await service.consumeToken(req.body.token, 'RESET_PASSWORD', req.body.password);
  res.json({ success: true, message: 'Password reset. Sign in again.', data: {} });
});

// 2. Only refresh uses cookies for authentication, with origin and session-bound CSRF checks.
authRoutes.post('/refresh', async (req, res) => {
  assert(
    trustedOrigin(req.headers.origin),
    403,
    'CSRF_REJECTED',
    'Untrusted request origin.',
  );
  const csrfToken = req.headers['x-csrf-token'];
  const refreshToken = req.cookies?.refreshToken;
  assert(
    typeof csrfToken === 'string' && typeof refreshToken === 'string',
    403,
    'CSRF_REJECTED',
    'Refresh cookie and CSRF token required.',
  );
  const result = await service.refresh(refreshToken, csrfToken);
  controller.setRefreshCookie(res, result.refreshToken, result.csrfToken);
  res.json({
    success: true,
    data: { accessToken: result.accessToken, csrfToken: result.csrfToken },
  });
});
authRoutes.get('/me', authenticate, async (req, res) => {
  res.json({ success: true, data: await authRepository.current(actor(req).id) });
});
authRoutes.get('/sessions', authenticate, async (req, res) => {
  res.json({
    success: true,
    data: await database.session.findMany({
      where: { userId: actor(req).id, revokedAt: null },
      select: { id: true, createdAt: true, expiresAt: true },
    }),
  });
});
authRoutes.patch(
  '/change-password',
  authenticate,
  validate(schemas.changePasswordSchema),
  async (req, res) => {
    await service.changePassword(actor(req).id, req.body.currentPassword, req.body.password);
    res.json({ success: true, message: 'Password changed; all sessions revoked.', data: {} });
  },
);
authRoutes.delete('/sessions/:id', authenticate, async (req, res) => {
  const { z } = await import('zod');
  const id = z.string().uuid().parse(req.params.id);
  await database.session.updateMany({
    where: { id, userId: actor(req).id },
    data: { revokedAt: new Date() },
  });
  res.json({ success: true, data: {} });
});
for (const endpoint of ['logout', 'logout-all']) {
  authRoutes.post(`/${endpoint}`, authenticate, async (req, res) => {
    await database.session.updateMany({
      where: endpoint === 'logout' ? { id: actor(req).sessionId } : { userId: actor(req).id },
      data: { revokedAt: new Date() },
    });
    res.clearCookie('refreshToken', { path: `${env.API_PREFIX}/auth` });
    res.clearCookie('remote_csrf', { path: '/' });
    res.json({ success: true, message: 'Signed out.', data: {} });
  });
}
