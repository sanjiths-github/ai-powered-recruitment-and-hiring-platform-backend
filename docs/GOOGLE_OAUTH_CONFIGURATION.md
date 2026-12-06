# Google OAuth configuration

## Current local callback and error recovery

The backend uses `http://localhost:5000/api/v1/integrations/google/callback`. The browser must return to the Express backend, which then redirects to the frontend Integrations page.

For the existing project `bionic-baton-489314-d4`, open [Google Auth Platform Clients](https://console.cloud.google.com/auth/clients?project=bionic-baton-489314-d4), choose the existing **Web application** matching `GOOGLE_CLIENT_ID`, and register that exact address under **Authorized redirect URIs**. It is not a JavaScript origin. Protocol, hostname, port, path and trailing slash must match. `127.0.0.1`, port 3000 and a trailing slash are different addresses.

On November 30, the Console was observed showing the matching callback and “OAuth client saved.” The subsequent reported error changed from `redirect_uri_mismatch` to a testing audience restriction, confirming that these are separate configuration checks.

For **403 access_denied / app has not completed Google verification**, open [Audience](https://console.cloud.google.com/auth/audience?project=bionic-baton-489314-d4). For an external app in Testing, add the exact Google account that will connect as a **Test user**. The reported connecting account was `sanjith@connectrader.io`; allowing a different Gmail account does not allow this account. Save and start a fresh connection from the platform. Allow time for Google configuration propagation.

During this implementation the Audience page was inspected with zero test users. `sanjith@connectrader.io` was added and saved; the Console then showed one test user and that exact account. Live consent still needs to be completed by the connecting user.

If the app is configured as Internal, only accounts in the permitted Workspace organization can connect. Workspace administrators can impose additional OAuth restrictions. Production access beyond the test audience requires Google's applicable publishing/verification process. Do not bypass Google's restrictions in code.

## Backend setup

Configure these values only in the gitignored backend `.env`:

```dotenv
GOOGLE_PROJECT_ID=your-existing-project
GOOGLE_CLIENT_ID=your-existing-web-client-id
GOOGLE_CLIENT_SECRET=your-local-secret
GOOGLE_REDIRECT_URI=http://localhost:5000/api/v1/integrations/google/callback
GOOGLE_TOKEN_ENCRYPTION_KEY=64-hexadecimal-characters-generated-from-32-random-bytes
FRONTEND_URL=http://localhost:3000
BACKEND_URL=http://localhost:5000
```

Keep the encryption key stable; changing it without migrating encrypted credentials requires affected recruiters to reconnect. Do not use a Gmail app password for Calendar OAuth. No secret or token is included in frontend configuration or diagnostic responses.

Enable **Google Calendar API** in the existing project. Configure Branding and Audience. The application requests OpenID verified email, Calendar events, free/busy and read-only calendar selection scopes. Each recruiter connects their own account, consents and chooses a writable calendar supporting Meet when needed. A connection is separate from platform sign-in.

The Integrations page displays public client ID and the callback obtained from the running backend, with a copy button and mismatch warning. It cannot read Google's registered URI allowlist or change Google Cloud configuration using an OAuth client secret.

## Tunnels and deployment

A frontend-only tunnel is insufficient for a remote recruiter's localhost callback. Expose a stable HTTPS backend address, set `BACKEND_URL`, `GOOGLE_REDIRECT_URI` and `FRONTEND_URL` consistently, register the exact public callback on the same Web client, and restart the backend. Do not derive a callback from untrusted request Host headers. Keep the authenticated OAuth initiation and callback on a compatible host so the browser-bound cookie returns. Production uses Secure HttpOnly cookies and requires HTTPS.

## Verification boundaries

Automated tests verify the generated callback parameter, PKCE, state expiry/replay/browser binding, credential encryption and authorization. A successful live consent/token exchange and real Meet/event lifecycle require the connecting account to pass Google's audience policies. They must not be reported as passed merely because a mocked gateway test passes.

Reference: [Google Web Server OAuth errors](https://developers.google.com/identity/protocols/oauth2/web-server?hl=en#authorization-errors-redirect-uri-mismatch).
