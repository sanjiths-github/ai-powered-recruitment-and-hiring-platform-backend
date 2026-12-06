// 1. Each test run owns unique fictional accounts; existing records are never truncated.
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Express } from 'express';
import { database } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import type { Actor } from '../src/types/express.js';

export const testPassword = 'Local-Test-Password-294!';

export async function mailToken(email: string, purpose: string): Promise<string> {
  const directory = path.resolve(env.STORAGE_PATH, 'mail');
  const files = await readdir(directory);
  for (const filename of files.reverse()) {
    const mail = JSON.parse(await readFile(path.join(directory, filename), 'utf8'));
    if (mail.to === email && mail.purpose === purpose) {
      const invitationToken = mail.text.match(/#token=([^\s]+)/)?.[1];
      return invitationToken ? decodeURIComponent(invitationToken) : mail.text.split('\n')[2];
    }
  }
  throw new Error('Expected local email was not delivered.');
}

export async function registerAccount(app: Express, role: 'CANDIDATE' | 'RECRUITER') {
  const email = `${role.toLowerCase()}-${randomUUID()}@example.test`;
  const registration = await request(app)
    .post('/api/v1/auth/register')
    .send({ email, password: testPassword, name: 'Fictional Test Account', role });
  if (registration.status !== 202) throw new Error(JSON.stringify(registration.body));
  const files = await readdir(path.resolve(env.STORAGE_PATH, 'mail'));
  let token: string | undefined;
  for (const filename of files.reverse()) {
    const mail = JSON.parse(
      await readFile(path.resolve(env.STORAGE_PATH, 'mail', filename), 'utf8'),
    );
    if (mail.to === email && mail.purpose === 'VERIFY_EMAIL') {
      token = mail.text.split('\n')[2];
      break;
    }
  }
  if (!token) throw new Error('Verification email not delivered.');
  const verification = await request(app).post('/api/v1/auth/verify-email').send({ token });
  if (verification.status !== 200) throw new Error(JSON.stringify(verification.body));
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: testPassword });
  if (login.status !== 200) throw new Error(JSON.stringify(login.body));
  return {
    email,
    id: login.body.data.user.id as string,
    token: login.body.data.accessToken as string,
    csrfToken: login.body.data.csrfToken as string,
    cookies: login.headers['set-cookie'],
    verificationToken: token,
  };
}

export async function testTaxonomy() {
  const category = await database.category.upsert({
    where: { slug: 'test-backend' },
    update: {},
    create: { name: 'Test Backend', slug: 'test-backend' },
  });
  for (const [name, normalizedName, slug, aliases] of [
    ['Node.js', 'node.js', 'node-js', ['nodejs']],
    ['React', 'react', 'react', ['reactjs']],
    ['PostgreSQL', 'postgresql', 'postgresql', ['postgres']],
    ['WordPress', 'wordpress', 'wordpress', ['word press']],
    ['AWS', 'aws', 'aws', []],
    ['React Native', 'react native', 'react-native', []],
  ] as const) {
    await database.skill.upsert({
      where: { normalizedName },
      update: {},
      create: {
        name,
        normalizedName,
        slug,
        aliases: { create: aliases.map((alias) => ({ normalizedName: alias })) },
      },
    });
  }
  return category;
}

export async function actorFor(token: string): Promise<Actor> {
  const { authenticateToken } = await import('../src/middleware/authenticate.js');
  return authenticateToken(token);
}

export function jobInput(companyId: string, categoryId: string) {
  return {
    companyId,
    categoryId,
    title: 'Node.js Developer',
    description: 'Build reliable Node.js services with PostgreSQL for our fictional team.',
    requiredSkills: ['nodejs', 'postgres'],
    preferredSkills: ['React'],
    deadline: new Date(Date.now() + 30 * 86400000).toISOString(),
    resumeRequired: true,
  };
}
