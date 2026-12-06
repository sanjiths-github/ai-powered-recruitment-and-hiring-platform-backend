import jwt from 'jsonwebtoken';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { database } from '../../../config/database.js';
import { env } from '../../../config/env.js';
import { hash } from '../../../utils/crypto.js';
import { assert } from '../../../utils/errors.js';
import { decryptGoogle } from './google.crypto.js';
import { googleScopes, oauthClient } from './google.service.js';

// Separate signing keys prevent browser-launch tickets being mistaken for platform access tokens.
const key = (purpose: string) => createHmac('sha256', env.JWT_ACCESS_SECRET).update(purpose).digest('hex');
export function mobileLaunchUrl(result: { url: string; browser: string }) {
  const state = new URL(result.url).searchParams.get('state');
  assert(state, 500, 'OAUTH_STATE_INVALID', 'OAuth request has no state.');
  const ticket = jwt.sign({ state, browser: result.browser }, key('mobile-launch'), { audience: 'mobile-launch', issuer: 'remotesaas', expiresIn: '60s', algorithm: 'HS256' });
  // Same origin as the registered callback is essential for the external browser's HttpOnly cookie.
  return `${new URL(env.GOOGLE_REDIRECT_URI).origin}${env.API_PREFIX}/integrations/google/mobile-start?ticket=${encodeURIComponent(ticket)}`;
}
export async function claimMobileLaunch(ticket: string) {
  const payload = jwt.verify(ticket, key('mobile-launch'), { audience: 'mobile-launch', issuer: 'remotesaas', algorithms: ['HS256'] }) as { state?: string; browser?: string };
  assert(typeof payload.state === 'string' && typeof payload.browser === 'string', 400, 'OAUTH_STATE_INVALID', 'Invalid mobile connection request.');
  const stateHash = hash(payload.state), browser = randomBytes(32).toString('base64url');
  const changed = await database.googleOAuthState.updateMany({ where: { hash: stateHash, browserHash: hash(payload.browser), usedAt: null, expiresAt: { gt: new Date() } }, data: { browserHash: hash(browser) } });
  assert(changed.count === 1, 400, 'OAUTH_STATE_INVALID', 'This browser launch has expired or was already used. Reconnect from the app.');
  const state = await database.googleOAuthState.findUniqueOrThrow({ where: { hash: stateHash } });
  const verifier = decryptGoogle(state.verifierEncrypted, stateHash);
  const url = oauthClient().generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: googleScopes, state: payload.state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' as never, include_granted_scopes: true });
  return { url, browser, callback: jwt.sign({ stateHash }, key('mobile-callback'), { audience: 'mobile-callback', issuer: 'remotesaas', expiresIn: '10m', algorithm: 'HS256' }) };
}
export function isMobileCallback(cookie: unknown, state: unknown): boolean {
  if (typeof cookie !== 'string' || typeof state !== 'string') return false;
  try { const payload = jwt.verify(cookie, key('mobile-callback'), { audience: 'mobile-callback', issuer: 'remotesaas', algorithms: ['HS256'] }) as { stateHash?: string }; return payload.stateHash === hash(state); } catch { return false; }
}
