import { env } from './env.js';

// Exact origin allowlist shared by HTTP, refresh-CSRF and Socket.IO. No wildcard origins.
export function allowedOrigins(): string[] {
  const mobile = env.MOBILE_ALLOWED_ORIGINS.split(',').map((value) => value.trim()).filter(Boolean);
  return [...new Set([env.FRONTEND_URL, ...mobile])];
}
export function trustedOrigin(origin: string | undefined): boolean {
  return Boolean(origin && allowedOrigins().includes(origin));
}
