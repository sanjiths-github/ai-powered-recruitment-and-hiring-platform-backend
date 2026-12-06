// AES-256-GCM binds each credential to its recruiter/company context.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '../../../config/env.js';
import { assert } from '../../../utils/errors.js';
function key() {
  assert(
    /^[a-f0-9]{64}$/i.test(env.GOOGLE_TOKEN_ENCRYPTION_KEY),
    503,
    'GOOGLE_NOT_CONFIGURED',
    'Google Calendar encryption is not configured.',
  );
  return Buffer.from(env.GOOGLE_TOKEN_ENCRYPTION_KEY, 'hex');
}
export function encryptGoogle(value: string, context: string): string {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [
    iv.toString('base64url'),
    encrypted.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
  ].join('.');
}
export function decryptGoogle(value: string, context: string): string {
  const [iv, content, tag] = value.split('.');
  const cipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv!, 'base64url'));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(Buffer.from(tag!, 'base64url'));
  return Buffer.concat([
    cipher.update(Buffer.from(content!, 'base64url')),
    cipher.final(),
  ]).toString('utf8');
}
