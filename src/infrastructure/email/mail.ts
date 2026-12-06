// 1. Local mock messages live in private storage, never in API responses or logs.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import { env } from '../../config/env.js';

export async function sendInterviewEmail(to: string, text: string): Promise<void> {
  if (env.EMAIL_PROVIDER === 'mock') {
    const directory = path.resolve(env.STORAGE_PATH, 'mail');
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, `${Date.now()}-${randomUUID()}.json`),
      JSON.stringify({ to, purpose: 'INTERVIEW_NOTIFICATION', text }),
      { mode: 0o600 },
    );
    return;
  }
  await nodemailer
    .createTransport({ host: env.SMTP_HOST, port: env.SMTP_PORT, secure: false })
    .sendMail({ from: env.EMAIL_FROM, to, subject: 'RemoteSaaS: interview schedule', text });
}

export async function sendAccountEmail(
  to: string,
  purpose: string,
  token: string,
  context = '',
): Promise<void> {
  const link =
    purpose === 'COMPANY_INVITATION'
      ? `${env.FRONTEND_URL}/accept-invitation#token=${encodeURIComponent(token)}`
      : null;
  const text = link
    ? `You have been invited to a RemoteSaaS company workspace.\n${context}\n\nAccept invitation: ${link}\n\nThis link expires in seven days and can be used once.`
    : `${purpose}\nSubmit this token to the corresponding account API:\n${token}\n${context ? `\n${context}\n` : ''}`;
  if (env.EMAIL_PROVIDER === 'mock') {
    const directory = path.resolve(env.STORAGE_PATH, 'mail');
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, `${Date.now()}-${randomUUID()}.json`),
      JSON.stringify({ to, purpose, text }, null, 2),
      { mode: 0o600 },
    );
    return;
  }
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: false,
  });
  await transport.sendMail({ from: env.EMAIL_FROM, to, subject: purpose, text });
}

// 2. Recruitment notifications contain no account token and never expose recipients in APIs.
export async function sendRecruitmentEmail(to: string, text: string): Promise<void> {
  if (env.EMAIL_PROVIDER === 'mock') {
    const directory = path.resolve(env.STORAGE_PATH, 'mail');
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, `${Date.now()}-${randomUUID()}.json`),
      JSON.stringify({ to, purpose: 'CANDIDATE_INVITATION', text }, null, 2),
      { mode: 0o600 },
    );
    return;
  }
  await nodemailer
    .createTransport({ host: env.SMTP_HOST, port: env.SMTP_PORT, secure: false })
    .sendMail({
      from: env.EMAIL_FROM,
      to,
      subject: 'RemoteSaaS: invitation to review a vacancy',
      text,
    });
}
