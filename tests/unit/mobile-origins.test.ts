import { afterEach, expect, it } from 'vitest';
import { env } from '../../src/config/env.js';
import { allowedOrigins, trustedOrigin } from '../../src/config/origins.js';
const previous = env.MOBILE_ALLOWED_ORIGINS;
afterEach(() => { env.MOBILE_ALLOWED_ORIGINS = previous; });
it('allows only explicitly configured mobile origins and keeps the existing web origin', () => {
  env.MOBILE_ALLOWED_ORIGINS = 'http://192.168.1.2:3000';
  expect(allowedOrigins()).toContain(env.FRONTEND_URL);
  expect(trustedOrigin('http://192.168.1.2:3000')).toBe(true);
  expect(trustedOrigin('http://192.168.1.2:9999')).toBe(false);
  expect(trustedOrigin('https://untrusted.example.test')).toBe(false);
  expect(trustedOrigin(undefined)).toBe(false);
});
