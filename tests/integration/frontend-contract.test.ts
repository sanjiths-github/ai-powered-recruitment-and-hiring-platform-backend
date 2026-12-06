// 1. These tests exercise only additive frontend support against an isolated PostgreSQL schema.
import { beforeAll, afterAll, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/app.js';
import { database } from '../../src/config/database.js';
import { registerAccount, jobInput, testTaxonomy } from '../helpers.js';

const app = createApp();
let recruiter: Awaited<ReturnType<typeof registerAccount>>;
let outsider: Awaited<ReturnType<typeof registerAccount>>;
let companyId: string;
beforeAll(async () => {
  recruiter = await registerAccount(app, 'RECRUITER');
  outsider = await registerAccount(app, 'RECRUITER');
  const response = await request(app)
    .post('/api/v1/companies')
    .auth(recruiter.token, { type: 'bearer' })
    .send({
      name: 'Fictional Frontend Company',
      website: `https://${randomUUID()}.example.test`,
      industry: 'Software',
      description: 'A fictional company used for frontend integration testing.',
      country: 'IN',
      details: { setupStep: 'BRANDING', city: 'Fictional City' },
    });
  expect(response.status).toBe(201);
  companyId = response.body.data.id;
}, 30000);
afterAll(async () => {
  await database.$disconnect();
});

it('does not expose candidate-match search to unapproved recruiters or reveal private profiles', async () => {
  const candidate = await registerAccount(app, 'CANDIDATE');
  const category = await testTaxonomy();
  const privacyCompany = await database.company.create({
    data: {
      name: 'Fictional privacy fixture',
      slug: randomUUID(),
      domain: `${randomUUID()}.example.test`,
      website: 'https://example.test',
      industry: 'Testing',
      description: 'Fictional privacy test company.',
      country: 'IN',
      verification: 'VERIFIED',
      memberships: { create: { userId: recruiter.id, role: 'OWNER' } },
    },
  });
  const job = await database.job.create({
    data: {
      companyId: privacyCompany.id,
      recruiterId: recruiter.id,
      categoryId: category.id,
      title: 'Private matching search fixture',
      slug: randomUUID(),
      description: 'A fictional test vacancy for candidate privacy.',
      status: 'PUBLISHED',
      deadline: new Date(Date.now() + 86400000),
    },
  });
  await database.candidateProfile.update({
    where: { userId: candidate.id },
    data: { headline: 'Node professional', visibility: 'VERIFIED_RECRUITERS', openToWork: true },
  });
  await database.match.create({
    data: { candidateId: candidate.id, jobId: job.id, score: 90, breakdown: {}, version: 'test' },
  });
  const search = () =>
    request(app)
      .get(`/api/v1/recruiters/me/search?companyId=${privacyCompany.id}&q=Node`)
      .auth(recruiter.token, { type: 'bearer' });
  expect((await search()).body.data.candidates).toHaveLength(0);
  await database.recruiterProfile.update({
    where: { userId: recruiter.id },
    data: { approved: true },
  });
  expect((await search()).body.data.candidates).toHaveLength(1);
  await database.candidateProfile.update({
    where: { userId: candidate.id },
    data: { visibility: 'PRIVATE' },
  });
  expect((await search()).body.data.candidates).toHaveLength(0);
  await database.recruiterProfile.update({
    where: { userId: recruiter.id },
    data: { approved: false },
  });
});

it('restores a browser session using an HttpOnly refresh cookie and readable session-bound CSRF cookie', async () => {
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: recruiter.email, password: 'Local-Test-Password-294!' });
  const cookies = login.headers['set-cookie'] as unknown as string[];
  expect(cookies.find((cookie) => cookie.startsWith('refreshToken='))).toContain('HttpOnly');
  expect(cookies.find((cookie) => cookie.startsWith('remote_csrf='))).not.toContain('HttpOnly');
  expect(cookies.find((cookie) => cookie.startsWith('remote_csrf='))).toContain('SameSite=Strict');
});
it('returns genuine zero-state dashboard values and exactly fourteen zero-activity days', async () => {
  const response = await request(app)
    .get(`/api/v1/recruiters/me/dashboard?companyId=${companyId}`)
    .auth(recruiter.token, { type: 'bearer' });
  expect(response.status).toBe(200);
  expect(response.body.data.statistics).toMatchObject({
    totalJobs: 0,
    activeJobs: 0,
    totalApplications: 0,
    matchedCandidates: 0,
  });
  expect(response.body.data.activity).toHaveLength(14);
  expect(new Set(response.body.data.activity.map((day: { date: string }) => day.date)).size).toBe(
    14,
  );
  expect(response.body.data.activity.every((day: { total: number }) => day.total === 0)).toBe(true);
  expect(response.body.data.canPublish).toBe(false);
});
it('prevents company dashboard and search IDOR', async () => {
  for (const path of [
    `/recruiters/me/dashboard?companyId=${companyId}`,
    `/recruiters/me/search?companyId=${companyId}&q=Fictional`,
  ]) {
    expect(
      (await request(app).get(`/api/v1${path}`).auth(outsider.token, { type: 'bearer' })).status,
    ).toBe(404);
  }
});
it('saves optional profile details without granting recruiter approval', async () => {
  const result = await request(app)
    .patch('/api/v1/recruiters/me')
    .auth(recruiter.token, { type: 'bearer' })
    .send({
      name: 'Fictional Frontend Recruiter',
      designation: 'Hiring Manager',
      phone: '2025550100',
      biography: 'Fictional test profile.',
      experienceYears: 2,
      specialization: ['Engineering'],
      details: { timezone: 'Asia/Kolkata', linkedinUrl: 'https://linkedin.com/in/fictional-qa' },
    });
  expect(result.status).toBe(200);
  expect(result.body.data.approved).toBe(false);
  expect(result.body.data.details.timezone).toBe('Asia/Kolkata');
});
it('preserves company details across persisted setup steps and validates taxonomy identifiers', async () => {
  const taxonomy = await testTaxonomy();
  const skill = await database.skill.findUniqueOrThrow({ where: { normalizedName: 'node.js' } });
  const result = await request(app)
    .patch(`/api/v1/companies/${companyId}`)
    .auth(recruiter.token, { type: 'bearer' })
    .send({
      details: { technologyIds: [skill.id], setupStep: 'PREFERENCES', workModes: ['REMOTE'] },
    });
  expect(result.status).toBe(200);
  expect(result.body.data.details.city).toBe('Fictional City');
  expect(result.body.data.details.technologyIds).toEqual([skill.id]);
  expect(
    (
      await request(app)
        .patch(`/api/v1/companies/${companyId}`)
        .auth(recruiter.token, { type: 'bearer' })
        .send({ details: { technologyIds: [randomUUID()] } })
    ).status,
  ).toBe(422);
  const job = await request(app)
    .post('/api/v1/jobs')
    .auth(recruiter.token, { type: 'bearer' })
    .send(jobInput(companyId, taxonomy.id));
  expect(job.status).toBe(201);
  const dashboard = await request(app)
    .get(`/api/v1/recruiters/me/dashboard?companyId=${companyId}&status=DRAFT`)
    .auth(recruiter.token, { type: 'bearer' });
  expect(dashboard.body.data.jobs[0].publishedAt).toBeNull();
  expect(dashboard.body.data.counts.DRAFT).toBe(1);
  const search = await request(app)
    .get(`/api/v1/recruiters/me/search?companyId=${companyId}&q=Node`)
    .auth(recruiter.token, { type: 'bearer' });
  expect(search.body.data.jobs).toHaveLength(1);
});
it('rejects fake image signatures and cross-company branding uploads', async () => {
  const invalid = await request(app)
    .post(`/api/v1/companies/${companyId}/logo`)
    .auth(recruiter.token, { type: 'bearer' })
    .attach('file', Buffer.from('not a PNG'), { filename: 'fake.png', contentType: 'image/png' });
  expect(invalid.status).toBe(422);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6B1cAAAAASUVORK5CYII=',
    'base64',
  );
  expect(
    (
      await request(app)
        .post(`/api/v1/companies/${companyId}/logo`)
        .auth(outsider.token, { type: 'bearer' })
        .attach('file', png, { filename: 'pixel.png', contentType: 'image/png' })
    ).status,
  ).toBe(404);
  const upload = await request(app)
    .post(`/api/v1/companies/${companyId}/logo`)
    .auth(recruiter.token, { type: 'bearer' })
    .attach('file', png, { filename: 'pixel.png', contentType: 'image/png' });
  expect(upload.status).toBe(201);
  expect(
    (
      await request(app)
        .get(`/api/v1/companies/${companyId}/logo`)
        .auth(recruiter.token, { type: 'bearer' })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .get(`/api/v1/companies/${companyId}/logo`)
        .auth(outsider.token, { type: 'bearer' })
    ).status,
  ).toBe(404);
});
