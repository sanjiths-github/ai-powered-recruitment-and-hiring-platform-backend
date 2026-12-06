import { expect, it } from 'vitest';
import { googleConfiguration } from '../../src/modules/integrations/google/google.configuration.js';

const settings = {
  GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com',
  GOOGLE_PROJECT_ID: 'example-project',
  GOOGLE_REDIRECT_URI: 'http://localhost:5000/api/v1/integrations/google/callback',
  BACKEND_URL: 'http://localhost:5000',
  API_PREFIX: '/api/v1',
};

it('reports the exact registered callback without exposing secret configuration', () => {
  const result = googleConfiguration({
    ...settings,
    GOOGLE_CLIENT_SECRET: 'never-return',
  } as typeof settings);
  expect(result.redirectUri).toBe(settings.GOOGLE_REDIRECT_URI);
  expect(result.callbackMatchesServer).toBe(true);
  expect(JSON.stringify(result)).not.toContain('never-return');
});

it.each([
  'http://localhost:3000/api/v1/integrations/google/callback',
  'http://127.0.0.1:5000/api/v1/integrations/google/callback',
  `${settings.GOOGLE_REDIRECT_URI}/`,
])('flags a callback that does not match this server: %s', (redirectUri) => {
  expect(
    googleConfiguration({ ...settings, GOOGLE_REDIRECT_URI: redirectUri }).callbackMatchesServer,
  ).toBe(false);
});

it('supports a public HTTPS backend and a custom API prefix', () => {
  expect(
    googleConfiguration({
      ...settings,
      BACKEND_URL: 'https://api.example.test/',
      API_PREFIX: '/api',
      GOOGLE_REDIRECT_URI: 'https://api.example.test/api/integrations/google/callback',
    }).callbackMatchesServer,
  ).toBe(true);
});
