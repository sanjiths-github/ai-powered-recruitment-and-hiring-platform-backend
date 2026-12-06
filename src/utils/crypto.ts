// 1. Opaque credentials use cryptographic randomness; only SHA-256 hashes are stored.
import { createHash, randomBytes } from 'node:crypto';

export function opaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hash(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}
