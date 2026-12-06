// Local-only delivery check. Never sends to a real candidate or Google attendee.
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { env } from '../src/config/env.js';
import { sendInterviewEmail } from '../src/infrastructure/email/mail.js';

if (
  env.EMAIL_PROVIDER !== 'smtp' ||
  !['localhost', '127.0.0.1'].includes(env.SMTP_HOST) ||
  env.SMTP_PORT !== 1025
)
  throw new Error('This audit requires the local Mailpit SMTP listener on port 1025.');
const marker = `interview-audit-${randomUUID()}`;
await sendInterviewEmail(
  'interview-smoke@example.test',
  `${marker}\nFictional local interview notification. No real interview is scheduled.\nStatus: SCHEDULED\nTimezone: UTC\nNo meeting link was fabricated.`,
);
const response = await fetch('http://localhost:8025/api/v1/messages');
if (!response.ok) throw new Error('Mailpit inbox could not be read.');
const inbox = (await response.json()) as { messages: { ID: string; Snippet: string }[] };
const found = inbox.messages.find((m) => m.Snippet.includes(marker));
if (!found) throw new Error('SMTP returned, but the message was not found in Mailpit.');
const detail = await fetch(`http://localhost:8025/api/v1/message/${found.ID}`);
const message = (await detail.json()) as { Text?: string };
if (!detail.ok || !message.Text?.includes(marker))
  throw new Error('The Mailpit message body did not match this audit.');
const result = {
  testedAt: new Date().toISOString(),
  smtpAccepted: true,
  mailpitMessageVerified: true,
  mailbox: 'interview-smoke@example.test',
  messageId: found.ID,
  realCandidateInvitationsSent: false,
};
await writeFile('docs/interview-mail-live-results.json', JSON.stringify(result, null, 2));
console.log('PASS: interview notification accepted by local SMTP and verified in Mailpit.');
