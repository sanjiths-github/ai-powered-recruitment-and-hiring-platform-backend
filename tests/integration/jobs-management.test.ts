// ======================================================
// 1. Isolated PostgreSQL lifecycle, authorization and AI regression coverage
// ======================================================
import { beforeAll, afterAll, it, expect } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { database } from '../../src/config/database.js';
import { registerAccount, testTaxonomy } from '../helpers.js';
import { executeAiTask } from '../../src/modules/ai/ai.service.js';
import type { AiProvider } from '../../src/modules/ai/providers/ai-provider.interface.js';
import { processOneMatchingTask } from '../../src/workers/job-matching.worker.js';
import { AppError } from '../../src/utils/errors.js';
const app = createApp();
let owner: Awaited<ReturnType<typeof registerAccount>>,
  outsider: typeof owner,
  viewer: typeof owner;
let companyId: string, categoryId: string, skillId: string, planId: string, firstId: string;
const headers = (token: string) => ({ Authorization: `Bearer ${token}` });
const draft = (overrides: Record<string, unknown> = {}) => ({
  companyId,
  categoryId,
  title: 'Fictional backend vacancy',
  description: 'Build reliable REST APIs with Node.js for a fictional QA company.',
  requiredSkills: [skillId],
  deadline: new Date(Date.now() + 7 * 86400000).toISOString(),
  worldwide: true,
  ...overrides,
});
const save = (id: string, input: Record<string, unknown>, token = owner.token) =>
  request(app).put(`/api/v1/recruiters/jobs/drafts/${id}`).set(headers(token)).send(input);
const status = (id: string, value: string, token = owner.token) =>
  request(app).patch(`/api/v1/jobs/${id}/status`).set(headers(token)).send({ status: value });
beforeAll(async () => {
  owner = await registerAccount(app, 'RECRUITER');
  outsider = await registerAccount(app, 'RECRUITER');
  viewer = await registerAccount(app, 'RECRUITER');
  categoryId = (await testTaxonomy()).id;
  skillId = (await database.skill.findUniqueOrThrow({ where: { slug: 'node-js' } })).id;
  const response = await request(app)
    .post('/api/v1/companies')
    .set(headers(owner.token))
    .send({
      name: 'Fictional Jobs QA',
      website: `https://${randomUUID()}.example.test`,
      industry: 'Technology',
      country: 'IN',
      description: 'This is an isolated fictional company for testing job management.',
      details: {
        worldwide: true,
        workModes: ['REMOTE'],
        technologyIds: [skillId],
        benefits: {
          ids: ['health'],
          description: 'Confirmed coverage',
          noAdditionalBenefits: false,
        },
        locations: [
          {
            id: randomUUID(),
            name: 'QA office',
            type: 'OFFICE',
            country: 'IN',
            region: '',
            city: 'Fictional City',
            address: '',
            postalCode: '',
            timezone: 'Asia/Kolkata',
            headquarters: false,
            public: false,
          },
        ],
      },
    });
  expect(response.status).toBe(201);
  companyId = response.body.data.id;
  await database.company.update({ where: { id: companyId }, data: { verification: 'VERIFIED' } });
  await database.recruiterProfile.update({
    where: { userId: owner.id },
    data: { designation: 'Recruiter', phone: '0000000000', approved: true },
  });
  await database.companyMembership.create({
    data: { companyId, userId: viewer.id, role: 'VIEWER' },
  });
  const plan = await database.plan.create({
    data: {
      name: `QA-${randomUUID()}`,
      jobLimit: 3,
      aiMonthlyLimit: 100,
      invitationMonthlyLimit: 10,
      teamLimit: 10,
    },
  });
  planId = plan.id;
  await database.subscription.updateMany({ where: { companyId }, data: { planId } });
}, 30000);
afterAll(() => database.$disconnect());

it('saves incomplete drafts idempotently and enforces company/member isolation', async () => {
  firstId = randomUUID();
  let response = await save(
    firstId,
    draft({ description: '', requiredSkills: [], deadline: undefined }),
  );
  expect(response.status).toBe(200);
  expect(response.body.data.status).toBe('DRAFT');
  expect(response.body.data.details.applicationDeadlineUnset).toBe(true);
  response = await save(firstId, draft({ title: 'Fictional draft updated' }));
  expect(response.status).toBe(200);
  expect(await database.job.count({ where: { id: firstId } })).toBe(1);
  expect((await save(randomUUID(), draft(), viewer.token)).status).toBe(403);
  expect((await save(firstId, draft(), outsider.token)).status).toBe(404);
  expect(
    (await request(app).get(`/api/v1/recruiters/jobs/${firstId}`).set(headers(outsider.token)))
      .status,
  ).toBe(404);
  expect(
    (
      await request(app)
        .get(`/api/v1/recruiters/jobs?companyId=${companyId}`)
        .set(headers(outsider.token))
    ).status,
  ).toBe(404);
});
it('provides server search, stable sort, pagination, status counts and skill/category filters', async () => {
  for (let i = 0; i < 6; i++)
    expect(
      (
        await save(
          randomUUID(),
          draft({
            title: `Sorting vacancy ${i}`,
            details: { department: i === 2 ? 'Platform engineering' : 'Quality' },
          }),
        )
      ).status,
    ).toBe(200);
  const query = (extra: string) =>
    request(app)
      .get(`/api/v1/recruiters/jobs?companyId=${companyId}&limit=2&sort=title-asc&${extra}`)
      .set(headers(owner.token));
  const page1 = await query('page=1'),
    page2 = await query('page=2');
  expect(page1.status).toBe(200);
  expect(page1.body.data.counts.all).toBe(7);
  expect(page1.body.data.pagination.totalPages).toBe(4);
  expect(
    page1.body.data.items
      .map((j: { id: string }) => j.id)
      .filter((id: string) => page2.body.data.items.some((j: { id: string }) => j.id === id)),
  ).toEqual([]);
  expect((await query('q=Platform')).body.data.pagination.total).toBe(1);
  expect((await query(`requiredSkills=${skillId}&skillMatch=all`)).body.data.pagination.total).toBe(
    7,
  );
  expect((await query(`categoryId=${randomUUID()}`)).body.data.pagination.total).toBe(0);
  expect((await query('status=DRAFT')).body.data.counts.draft).toBe(7);
  expect((await query('salaryMin=5000')).status).toBe(422);
  expect((await query('minApplications=1')).body.data.pagination.total).toBe(0);
});
it('validates full publication, recruiter/company approval and atomic active-job allowance', async () => {
  const incomplete = randomUUID();
  expect((await save(incomplete, draft({ requiredSkills: [], description: '' }))).status).toBe(200);
  expect((await status(incomplete, 'PUBLISHED')).status).toBe(422);
  await database.company.update({ where: { id: companyId }, data: { verification: 'PENDING' } });
  expect((await status(firstId, 'PUBLISHED')).status).toBe(403);
  await database.company.update({ where: { id: companyId }, data: { verification: 'VERIFIED' } });
  await database.recruiterProfile.update({
    where: { userId: owner.id },
    data: { approved: false },
  });
  expect((await status(firstId, 'PUBLISHED')).status).toBe(403);
  await database.recruiterProfile.update({ where: { userId: owner.id }, data: { approved: true } });
  await database.plan.update({ where: { id: planId }, data: { jobLimit: 1 } });
  const other = randomUUID();
  await save(other, draft());
  const results = await Promise.all([status(firstId, 'PUBLISHED'), status(other, 'PUBLISHED')]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
  expect(await database.job.count({ where: { companyId, status: 'PUBLISHED' } })).toBe(1);
  const active = await database.job.findFirstOrThrow({ where: { companyId, status: 'PUBLISHED' } });
  firstId = active.id;
  await database.plan.update({ where: { id: planId }, data: { jobLimit: 3 } });
});
it('queues real deterministic matching and filters inaccessible candidates from stored counts', async () => {
  const candidate = await registerAccount(app, 'CANDIDATE');
  await database.candidateProfile.update({
    where: { userId: candidate.id },
    data: {
      visibility: 'VERIFIED_RECRUITERS',
      openToWork: true,
      experienceYears: 3,
      country: 'IN',
      workModes: ['REMOTE'],
      employmentTypes: ['FULL_TIME'],
      skills: { create: { skillId } },
    },
  });
  expect(
    (await database.jobMatchingTask.findUniqueOrThrow({ where: { jobId: firstId } })).status,
  ).toBe('PENDING');
  for (let attempt = 0; attempt < 30; attempt++) {
    await processOneMatchingTask();
    if (
      (await database.jobMatchingTask.findUniqueOrThrow({ where: { jobId: firstId } })).status !==
      'PENDING'
    )
      break;
  }
  const task = await database.jobMatchingTask.findUniqueOrThrow({ where: { jobId: firstId } });
  expect(task.status).toBe('COMPLETED');
  expect(await database.match.count({ where: { jobId: firstId, candidateId: candidate.id } })).toBe(
    1,
  );
  const details = () =>
    request(app).get(`/api/v1/recruiters/jobs/${firstId}`).set(headers(owner.token));
  const visibleBefore = (await details()).body.data.statistics.matchedCandidates;
  expect(visibleBefore).toBeGreaterThanOrEqual(1);
  await database.candidateProfile.update({
    where: { userId: candidate.id },
    data: { visibility: 'PRIVATE' },
  });
  expect((await details()).body.data.statistics.matchedCandidates).toBe(visibleBefore - 1);
  expect(
    (
      await request(app)
        .post(`/api/v1/recruiters/jobs/${firstId}/recalculate-matches`)
        .set(headers(viewer.token))
    ).status,
  ).toBe(403);
});
it('preserves publication timestamps and snapshots across pause, editing, resume and duplication', async () => {
  const before = await database.job.findUniqueOrThrow({ where: { id: firstId } });
  expect((await save(firstId, draft())).status).toBe(409);
  expect((await status(firstId, 'PAUSED')).status).toBe(200);
  expect(
    (
      await save(
        firstId,
        draft({
          description: 'An updated fictional requirement: build Node.js REST APIs.',
          preferredSkills: [],
          details: { benefitIds: ['health'] },
        }),
      )
    ).status,
  ).toBe(200);
  expect((await status(firstId, 'PUBLISHED')).status).toBe(200);
  expect((await database.job.findUniqueOrThrow({ where: { id: firstId } })).publishedAt).toEqual(
    before.publishedAt,
  );
  const copy = await request(app)
    .post(`/api/v1/recruiters/jobs/${firstId}/duplicate`)
    .set(headers(owner.token));
  expect(copy.status).toBe(201);
  expect(copy.body.data.id).not.toBe(firstId);
  expect(copy.body.data.status).toBe('DRAFT');
  expect(copy.body.data.publishedAt).toBeNull();
  expect(copy.body.data.details.applicationDeadlineUnset).toBe(true);
  expect(await database.application.count({ where: { jobId: copy.body.data.id } })).toBe(0);
  expect(await database.match.count({ where: { jobId: copy.body.data.id } })).toBe(0);
  expect((await status(copy.body.data.id, 'PUBLISHED')).status).toBe(409);
  expect((await status(firstId, 'CLOSED')).status).toBe(200);
  expect((await status(firstId, 'PUBLISHED')).status).toBe(409);
  expect((await status(firstId, 'ARCHIVED')).status).toBe(200);
  expect(
    await database.jobStatusHistory.count({ where: { jobId: firstId } }),
  ).toBeGreaterThanOrEqual(5);
});
it('rejects unconfirmed benefits, foreign offices and overlapping required/preferred skills', async () => {
  expect((await save(randomUUID(), draft({ details: { benefitIds: ['equity'] } }))).status).toBe(
    422,
  );
  expect((await save(randomUUID(), draft({ details: { officeId: randomUUID() } }))).status).toBe(
    422,
  );
  expect((await save(randomUUID(), draft({ preferredSkills: [skillId] }))).status).toBe(422);
});
it('reports expired publication records outside active counts without inventing dates', async () => {
  const id = randomUUID();
  await save(id, draft());
  await database.job.update({
    where: { id },
    data: { status: 'PUBLISHED', deadline: new Date(Date.now() - 1000) },
  });
  const response = await request(app)
    .get(`/api/v1/recruiters/jobs?companyId=${companyId}&status=EXPIRED`)
    .set(headers(owner.token));
  expect(response.status).toBe(200);
  expect(
    response.body.data.items.some(
      (job: { id: string; effectiveStatus: string }) =>
        job.id === id && job.effectiveStatus === 'EXPIRED',
    ),
  ).toBe(true);
  expect(response.body.data.statistics.active).toBe(0);
});

// 2. The same provider boundary supports repeatable AI tests without live inference.
function mockProvider(output: unknown): AiProvider {
  return {
    health: async () => ({ available: true, modelInstalled: true }),
    generate: async <T>(_instruction: string, _source: string, schema: z.ZodType<T>) =>
      schema.parse(output),
  };
}
it('recovers the latest company description only for its owner and authorized company', async () => {
  const task = await database.aiTask.create({
    data: {
      userId: owner.id,
      kind: 'COMPANY_DESCRIPTION',
      status: 'COMPLETED',
      input: { billingCompanyId: companyId, source: 'Fictional company facts for recovery.' },
      output: {
        text: 'A fictional company description prepared for review.',
        suggestions: [],
        reviewRequired: true,
      },
    },
  });
  const path = `/api/v1/ai/tasks/latest-company-description?companyId=${companyId}`;
  const recovered = await request(app).get(path).set(headers(owner.token));
  expect(recovered.status).toBe(200);
  expect(recovered.body.data.id).toBe(task.id);
  expect(recovered.body.data.output.text).toContain('fictional company');
  expect(recovered.body.data).not.toHaveProperty('input');
  expect((await request(app).get(path).set(headers(outsider.token))).status).toBe(404);
  const viewerResult = await request(app).get(path).set(headers(viewer.token));
  expect(viewerResult.status).toBe(200);
  expect(viewerResult.body.data).toBeNull();
});
it('validates generated job content and grounds extraction against approved aliases', async () => {
  const source = 'We need a Node.js developer for REST APIs.';
  const result = await executeAiTask(
    { kind: 'JOB_DESCRIPTION', input: { source } },
    mockProvider({
      jobTitle: 'Backend Developer',
      description: 'Build REST APIs with Node.js using the recruiter supplied requirements.',
      requiredSkills: [{ name: 'Node.js', evidence: 'Node.js' }],
      preferredSkills: [],
      suggestedSkills: ['WordPress'],
      missingFields: ['Salary', 'Deadline'],
    }),
  );
  expect(result).toMatchObject({ reviewRequired: true, requiredSkills: [{ skillId }] });
  const extracted = await executeAiTask(
    { kind: 'SKILL_EXTRACTION', input: { source } },
    mockProvider({ skills: [{ name: 'Node.js', evidence: 'Node.js' }] }),
  );
  expect(extracted).toMatchObject({ skills: [{ skillId }] });
  await expect(
    executeAiTask(
      { kind: 'SKILL_EXTRACTION', input: { source } },
      mockProvider({ skills: [{ name: 'WordPress', evidence: 'Node.js' }] }),
    ),
  ).rejects.toMatchObject({ code: 'AI_UNSUPPORTED_CLAIM' });
  await expect(
    executeAiTask(
      { kind: 'JOB_DESCRIPTION', input: { source } },
      mockProvider({ jobTitle: 'Bad output' }),
    ),
  ).rejects.toMatchObject({ status: 422 });
});
it('keeps skill recommendations optional, validates screening output and preserves manual editing on AI failure', async () => {
  const source = 'Build backend APIs using Node.js.';
  const suggestions = await executeAiTask(
    { kind: 'JOB_SKILL_SUGGESTIONS', input: { source } },
    mockProvider({
      suggestions: [
        { name: 'WordPress', reason: 'Optional CMS integration experience.' },
        { name: 'Unregistered QA technology', reason: 'Unresolved optional suggestion.' },
      ],
    }),
  );
  expect(suggestions).toMatchObject({
    reviewRequired: true,
    suggestions: [{ skillId: expect.any(String) }, { skillId: null }],
  });
  const improved = await executeAiTask(
    { kind: 'JOB_IMPROVEMENT', input: { source } },
    mockProvider({ text: 'Build clear and reliable backend APIs using Node.js.', suggestions: [] }),
  );
  expect(improved).toMatchObject({ reviewRequired: true });
  const questions = await executeAiTask(
    { kind: 'JOB_SCREENING', input: { source } },
    mockProvider({ questions: ['Describe how you build Node.js APIs.'] }),
  );
  expect(questions).toMatchObject({ reviewRequired: true });
  await expect(
    executeAiTask(
      { kind: 'JOB_SCREENING', input: { source } },
      mockProvider({ questions: ['What is your marital status?'] }),
    ),
  ).rejects.toMatchObject({ code: 'AI_DISCRIMINATORY_CONTENT' });
  const unavailable: AiProvider = {
    health: async () => ({ available: false, modelInstalled: false }),
    generate: async () => {
      throw new AppError(503, 'AI_UNAVAILABLE', 'Local AI unavailable.');
    },
  };
  await expect(
    executeAiTask({ kind: 'JOB_IMPROVEMENT', input: { source } }, unavailable),
  ).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
  expect((await save(randomUUID(), draft())).status).toBe(200);
});
