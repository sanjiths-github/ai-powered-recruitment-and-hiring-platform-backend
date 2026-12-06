import { OAuth2Client } from 'google-auth-library';
import { calendar_v3 } from 'googleapis/build/src/apis/calendar/v3.js';
import { randomBytes } from 'node:crypto';
import { database, transaction } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import { companyAccess } from '../../../middleware/company-access.js';
import { assert, AppError } from '../../../utils/errors.js';
import { hash } from '../../../utils/crypto.js';
import type { Actor } from '../../../types/express.js';
import { encryptGoogle, decryptGoogle } from './google.crypto.js';

export const googleScopes = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
];
export function oauthClient() {
  assert(
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET,
    503,
    'GOOGLE_NOT_CONFIGURED',
    'Google Calendar is not configured on this server.',
  );
  return new OAuth2Client({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: env.GOOGLE_REDIRECT_URI,
  });
}
export function connectionProjection(
  c: {
    id: string;
    email: string;
    calendarId: string;
    calendarName: string;
    scopes: string[];
    status: string;
    createdAt: Date;
    lastSyncedAt: Date | null;
    delegateManagers: boolean;
    shareAvailability: boolean;
  } | null,
) {
  return c
    ? {
        id: c.id,
        email: c.email,
        calendarId: c.calendarId,
        calendarName: c.calendarName,
        scopes: c.scopes,
        status: c.status,
        connectedAt: c.createdAt,
        lastSyncedAt: c.lastSyncedAt,
        delegateManagers: c.delegateManagers,
        shareAvailability: c.shareAvailability,
      }
    : { status: 'DISCONNECTED' };
}
// 1. Offline authorization is state-bound, session-bound, browser-bound and protected by PKCE.
export async function beginGoogle(current: Actor, companyId: string) {
  await companyAccess(current, companyId, true);
  const client = oauthClient(),
    pkce = await client.generateCodeVerifierAsync(),
    state = randomBytes(32).toString('base64url'),
    browser = randomBytes(32).toString('base64url');
  await database.googleOAuthState.create({
    data: {
      hash: hash(state),
      userId: current.id,
      companyId,
      sessionId: current.sessionId,
      browserHash: hash(browser),
      verifierEncrypted: encryptGoogle(pkce.codeVerifier, hash(state)),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    },
  });
  return {
    browser,
    url: client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: googleScopes,
      state,
      code_challenge: pkce.codeChallenge,
      code_challenge_method: 'S256' as never,
      include_granted_scopes: true,
    }),
  };
}
export async function finishGoogle(state: string, code: string, browser: string) {
  const saved = await transaction(async (tx) => {
    const row = await tx.googleOAuthState.findUnique({ where: { hash: hash(state) } });
    assert(
      row && !row.usedAt && row.expiresAt > new Date() && row.browserHash === hash(browser),
      400,
      'OAUTH_STATE_INVALID',
      'This Google connection request is invalid or expired.',
    );
    const session = await tx.session.findUnique({
      where: { id: row.sessionId },
      include: { user: true },
    });
    assert(
      session &&
        !session.revokedAt &&
        session.expiresAt > new Date() &&
        !session.user.suspendedAt &&
        !session.user.deletedAt,
      401,
      'UNAUTHORIZED',
      'Sign in and reconnect Google Calendar.',
    );
    await companyAccess(
      {
        id: row.userId,
        sessionId: row.sessionId,
        role: session.user.role,
        emailVerified: Boolean(session.user.emailVerifiedAt),
      },
      row.companyId,
      true,
      tx,
    );
    await tx.googleOAuthState.update({ where: { hash: row.hash }, data: { usedAt: new Date() } });
    return row;
  });
  const client = oauthClient();
  const { tokens } = await client.getToken({
    code,
    codeVerifier: decryptGoogle(saved.verifierEncrypted, saved.hash),
    redirect_uri: env.GOOGLE_REDIRECT_URI,
  });
  assert(
    tokens.id_token && tokens.access_token,
    400,
    'GOOGLE_TOKEN_INVALID',
    'Google did not return the required account credentials.',
  );
  const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: env.GOOGLE_CLIENT_ID,
    }),
    identity = ticket.getPayload();
  assert(
    identity?.sub && identity.email && identity.email_verified,
    400,
    'GOOGLE_ACCOUNT_INVALID',
    'A verified Google account is required.',
  );
  const granted = (tokens.scope ?? '').split(' ');
  assert(
    googleScopes
      .filter((scope) => scope.startsWith('https://'))
      .every((scope) => granted.includes(scope)),
    400,
    'GOOGLE_SCOPE_MISSING',
    'Grant the calendar event, availability and calendar selection permissions to connect.',
  );
  const context = `${saved.userId}:${saved.companyId}`;
  return transaction(async (tx) => {
    const member = await tx.companyMembership.findFirst({
      where: {
        userId: saved.userId,
        companyId: saved.companyId,
        active: true,
        removedAt: null,
        role: { not: 'VIEWER' },
        user: { deletedAt: null, suspendedAt: null },
      },
    });
    assert(member, 403, 'FORBIDDEN', 'Company access changed during Google authorization.');
    const old = await tx.googleOAuthConnection.findUnique({
      where: { userId_companyId: { userId: saved.userId, companyId: saved.companyId } },
    });
    assert(
      tokens.refresh_token || (old?.googleSubject === identity.sub && old.refreshTokenEncrypted),
      400,
      'GOOGLE_OFFLINE_ACCESS_REQUIRED',
      'Reconnect and grant offline Calendar access.',
    );
    const fields = {
      googleSubject: identity.sub,
      email: identity.email!,
      accessTokenEncrypted: encryptGoogle(tokens.access_token!, context),
      expiresAt: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
      scopes: granted,
      status: 'CONNECTED',
      ...(tokens.refresh_token
        ? { refreshTokenEncrypted: encryptGoogle(tokens.refresh_token, context) }
        : {}),
    };
    const connection = await tx.googleOAuthConnection.upsert({
      where: { userId_companyId: { userId: saved.userId, companyId: saved.companyId } },
      create: { userId: saved.userId, companyId: saved.companyId, ...fields },
      update: {
        ...fields,
        ...(old?.googleSubject !== identity.sub
          ? { calendarId: 'primary', calendarName: 'Primary calendar', delegateManagers: false }
          : {}),
      },
    });
    await tx.auditLog.create({
      data: { actorId: saved.userId, action: 'GOOGLE_CONNECTED', resourceId: connection.id },
    });
    return connectionProjection(connection);
  });
}
// 2. Never return tokens; refresh persisted credentials before authorized provider operations.
export async function connectedCalendar(connectionId: string) {
  const connection = await database.googleOAuthConnection.findUnique({
    where: { id: connectionId },
  });
  assert(
    connection?.status === 'CONNECTED' && connection.refreshTokenEncrypted,
    409,
    'GOOGLE_RECONNECT_REQUIRED',
    'Reconnect the organizing recruiter’s Google Calendar.',
  );
  const member = await database.companyMembership.findFirst({
    where: {
      userId: connection.userId,
      companyId: connection.companyId,
      active: true,
      removedAt: null,
      role: { not: 'VIEWER' },
      user: { deletedAt: null, suspendedAt: null },
    },
  });
  assert(
    member,
    403,
    'GOOGLE_ORGANIZER_UNAVAILABLE',
    'The organizing recruiter no longer has active company access.',
  );
  const context = `${connection.userId}:${connection.companyId}`,
    client = oauthClient();
  client.setCredentials({
    refresh_token: decryptGoogle(connection.refreshTokenEncrypted, context),
    access_token: connection.accessTokenEncrypted
      ? decryptGoogle(connection.accessTokenEncrypted, context)
      : undefined,
    expiry_date: connection.expiresAt?.getTime(),
  });
  if (!connection.expiresAt || connection.expiresAt.getTime() < Date.now() + 60_000) {
    try {
      const { credentials } = await client.refreshAccessToken();
      assert(
        credentials.access_token,
        502,
        'GOOGLE_REFRESH_FAILED',
        'Google did not return an access token.',
      );
      await database.googleOAuthConnection.update({
        where: { id: connection.id },
        data: {
          accessTokenEncrypted: encryptGoogle(credentials.access_token, context),
          expiresAt: credentials.expiry_date ? new Date(credentials.expiry_date) : null,
          ...(credentials.refresh_token
            ? { refreshTokenEncrypted: encryptGoogle(credentials.refresh_token, context) }
            : {}),
        },
      });
      client.setCredentials({ ...client.credentials, ...credentials });
    } catch {
      await database.googleOAuthConnection.update({
        where: { id: connection.id },
        data: { status: 'RECONNECT_REQUIRED' },
      });
      throw new AppError(
        409,
        'GOOGLE_RECONNECT_REQUIRED',
        'Google Calendar authorization expired or was revoked. Reconnect your account.',
      );
    }
  }
  return {
    connection,
    client,
    calendar: new calendar_v3.Calendar({ auth: client, timeout: 15000 }),
  };
}
export async function ownConnection(current: Actor, companyId: string) {
  await companyAccess(current, companyId, true);
  const c = await database.googleOAuthConnection.findUnique({
    where: { userId_companyId: { userId: current.id, companyId } },
  });
  assert(c, 409, 'GOOGLE_RECONNECT_REQUIRED', 'Connect your Google Calendar first.');
  return connectedCalendar(c.id);
}
