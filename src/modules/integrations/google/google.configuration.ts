// Public OAuth metadata helps administrators compare Google's registration with the running server.
// Client secrets, encryption keys and account tokens must never be included here.
export function googleConfiguration(settings: {
  GOOGLE_CLIENT_ID: string;
  GOOGLE_PROJECT_ID: string;
  GOOGLE_REDIRECT_URI: string;
  BACKEND_URL: string;
  API_PREFIX: string;
}) {
  const expectedCallback = `${settings.BACKEND_URL.replace(/\/$/, '')}${settings.API_PREFIX}/integrations/google/callback`;
  return {
    clientId: settings.GOOGLE_CLIENT_ID,
    redirectUri: settings.GOOGLE_REDIRECT_URI,
    expectedCallback,
    callbackMatchesServer: settings.GOOGLE_REDIRECT_URI === expectedCallback,
    consoleUrl: `https://console.cloud.google.com/auth/clients${settings.GOOGLE_PROJECT_ID ? `?project=${encodeURIComponent(settings.GOOGLE_PROJECT_ID)}` : ''}`,
  };
}
