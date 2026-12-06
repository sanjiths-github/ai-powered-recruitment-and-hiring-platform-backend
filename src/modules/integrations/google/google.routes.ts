import { Router } from 'express';
import { z } from 'zod';
import { database } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import { authenticate, actor } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { companyAccess } from '../../../middleware/company-access.js';
import { assert } from '../../../utils/errors.js';
import { probeCompanyAvailability } from './google.availability.js';
import * as service from './google.service.js';
import { googleConfiguration } from './google.configuration.js';
import { mobileLaunchUrl, claimMobileLaunch, isMobileCallback } from './google.mobile.js';

export const googleRoutes = Router();
const companyId = (value: unknown) => z.string().uuid().parse(value);
googleRoutes.get('/callback', async (req, res) => {
  const mobile = isMobileCallback(req.cookies.google_oauth_mobile, req.query.state);
  res.clearCookie('google_oauth_mobile', { path: `${env.API_PREFIX}/integrations/google/callback` });
  try {
    assert(!req.query.error, 400, 'OAUTH_DENIED', 'Google consent was denied.');
    await service.finishGoogle(
      z.string().min(32).max(200).parse(req.query.state),
      z.string().min(1).max(3000).parse(req.query.code),
      z.string().min(32).parse(req.cookies.google_oauth_browser),
    );
    res
      .clearCookie('google_oauth_browser', {
        path: `${env.API_PREFIX}/integrations/google/callback`,
      })
      .redirect(mobile ? 'remotesaas://google-calendar?status=connected' : `${env.FRONTEND_URL}/recruiter/settings/integrations?google=connected`);
  } catch {
    res
      .clearCookie('google_oauth_browser', {
        path: `${env.API_PREFIX}/integrations/google/callback`,
      })
      .redirect(mobile ? 'remotesaas://google-calendar?status=connection-failed' : `${env.FRONTEND_URL}/recruiter/settings/integrations?google=connection-failed`);
  }
});
googleRoutes.get('/mobile-start', async (req, res) => {
  const result = await claimMobileLaunch(z.string().min(20).max(4000).parse(req.query.ticket));
  const cookie = { httpOnly: true, secure: env.NODE_ENV === 'production', sameSite: 'lax' as const, maxAge: 600000, path: `${env.API_PREFIX}/integrations/google/callback` };
  res.cookie('google_oauth_browser', result.browser, cookie).cookie('google_oauth_mobile', result.callback, cookie).redirect(result.url);
});
googleRoutes.use(authenticate, authorize('RECRUITER'));
googleRoutes.get('/status', async (req, res) => {
  const id = companyId(req.query.companyId);
  await companyAccess(actor(req), id);
  const c = await database.googleOAuthConnection.findUnique({
    where: { userId_companyId: { userId: actor(req).id, companyId: id } },
  });
  res.set('Cache-Control', 'private, no-store').json({
    success: true,
    data: {
      ...service.connectionProjection(c),
      configured: Boolean(
        env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_TOKEN_ENCRYPTION_KEY,
      ),
      configuration: googleConfiguration(env),
    },
  });
});
googleRoutes.get('/connect', async (req, res) => {
  const result = await service.beginGoogle(actor(req), companyId(req.query.companyId));
  if (req.query.mobile === 'true') { res.json({ success: true, data: { url: mobileLaunchUrl(result) } }); return; }
  res.cookie('google_oauth_browser', result.browser, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 600000,
    path: `${env.API_PREFIX}/integrations/google/callback`,
  });
  res.json({ success: true, data: { url: result.url } });
});
googleRoutes.get('/calendars', async (req, res) => {
  const { calendar } = await service.ownConnection(actor(req), companyId(req.query.companyId));
  const result = await calendar.calendarList.list({ minAccessRole: 'writer', maxResults: 100 });
  res.json({
    success: true,
    data: (result.data.items ?? []).map((c) => ({
      id: c.id,
      name: c.summary,
      primary: c.primary,
      supportsMeet:
        c.conferenceProperties?.allowedConferenceSolutionTypes?.includes('hangoutsMeet') ?? false,
    })),
  });
});
googleRoutes.patch('/calendar', async (req, res) => {
  const input = z
    .object({
      companyId: z.string().uuid(),
      calendarId: z.string().min(1).max(500),
      delegateManagers: z.boolean().default(false),
      shareAvailability: z.boolean().default(false),
    })
    .strict()
    .parse(req.body);
  const { calendar, connection } = await service.ownConnection(actor(req), input.companyId);
  const selected = await calendar.calendarList.get({ calendarId: input.calendarId });
  assert(
    ['owner', 'writer'].includes(selected.data.accessRole ?? ''),
    403,
    'CALENDAR_READ_ONLY',
    'Choose a calendar you can manage.',
  );
  const updated = await database.googleOAuthConnection.update({
    where: { id: connection.id },
    data: {
      calendarId: input.calendarId,
      calendarName: selected.data.summary ?? input.calendarId,
      delegateManagers: input.delegateManagers,
      shareAvailability: input.shareAvailability,
    },
  });
  res.json({ success: true, data: service.connectionProjection(updated) });
});
googleRoutes.post('/disconnect', async (req, res) => {
  const input = z.object({ companyId: z.string().uuid() }).strict().parse(req.body);
  await companyAccess(actor(req), input.companyId, true);
  const c = await database.googleOAuthConnection.findUnique({
    where: { userId_companyId: { userId: actor(req).id, companyId: input.companyId } },
  });
  let revoked = false;
  if (c?.status === 'CONNECTED') {
    try {
      const { client } = await service.connectedCalendar(c.id);
      await client.revokeCredentials();
      revoked = true;
    } catch {
      /* Local disconnection still removes all stored credentials. */
    }
  }
  if (c)
    await database.googleOAuthConnection.update({
      where: { id: c.id },
      data: {
        status: 'DISCONNECTED',
        accessTokenEncrypted: null,
        refreshTokenEncrypted: null,
        expiresAt: null,
      },
    });
  res.json({ success: true, data: { disconnected: true, googleRevocationConfirmed: revoked } });
});
googleRoutes.post('/availability', async (req, res) => {
  const input = z
    .object({
      companyId: z.string().uuid(),
      start: z.iso.datetime({ offset: true }),
      end: z.iso.datetime({ offset: true }),
      panelIds: z.array(z.string().uuid()).max(12).default([]),
    })
    .strict()
    .parse(req.body);
  assert(
    new Date(input.end) > new Date(input.start) &&
      new Date(input.end).getTime() - new Date(input.start).getTime() <= 7 * 86400000,
    422,
    'INVALID_RANGE',
    'Choose an availability range of up to seven days.',
  );
  const { connection } = await service.ownConnection(actor(req), input.companyId);
  const result = await probeCompanyAvailability(
    input.companyId,
    connection.id,
    input.panelIds,
    new Date(input.start),
    (new Date(input.end).getTime() - new Date(input.start).getTime()) / 60000,
  );
  res.json({
    success: true,
    data: { ...result, busy: result.participants.flatMap((p) => p.busy) },
  });
});
