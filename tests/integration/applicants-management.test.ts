import { beforeAll, afterAll, it, expect } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { database } from '../../src/config/database.js';
import { registerAccount, testTaxonomy, actorFor } from '../helpers.js';
import { enqueueAiTask, executeAiTask, taskByOwner } from '../../src/modules/ai/ai.service.js';
import { applicationAccess } from '../../src/modules/applications/application.service.js';
import { professionalAiSource } from '../../src/modules/applications/applicant-analysis.js';
import type { AiProvider } from '../../src/modules/ai/providers/ai-provider.interface.js';
const app = createApp();
const questionId = randomUUID();
let owner: Awaited<ReturnType<typeof registerAccount>>,
  candidate: typeof owner,
  otherCandidate: typeof owner,
  recruiter: typeof owner,
  viewer: typeof owner,
  outsider: typeof owner;
let companyId: string,
  jobId: string,
  applicationId: string,
  secondId: string,
  skillId: string,
  resumeId: string,
  noteId: string;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const list = (query: Record<string, string> = {}, token = owner.token) =>
  request(app)
    .get('/api/v1/recruiters/applications')
    .query({ companyId, ...query })
    .set(auth(token));
beforeAll(async () => {
  owner = await registerAccount(app, 'RECRUITER');
  recruiter = await registerAccount(app, 'RECRUITER');
  viewer = await registerAccount(app, 'RECRUITER');
  outsider = await registerAccount(app, 'RECRUITER');
  candidate = await registerAccount(app, 'CANDIDATE');
  otherCandidate = await registerAccount(app, 'CANDIDATE');
  const category = await testTaxonomy();
  skillId = (await database.skill.findUniqueOrThrow({ where: { slug: 'node-js' } })).id;
  const company = await database.company.create({
    data: {
      name: 'Fictional Applicants QA',
      slug: randomUUID(),
      domain: `${randomUUID()}.example.test`,
      website: 'https://example.test',
      industry: 'Technology',
      description: 'An isolated fictional applicant testing company.',
      country: 'IN',
      verification: 'VERIFIED',
      memberships: {
        create: [
          { userId: owner.id, role: 'OWNER' },
          { userId: recruiter.id, role: 'RECRUITER' },
          { userId: viewer.id, role: 'VIEWER' },
        ],
      },
    },
  });
  companyId = company.id;
  const plan = await database.plan.create({
    data: { name: randomUUID(), jobLimit: 10, aiMonthlyLimit: 3, invitationMonthlyLimit: 10 },
  });
  await database.subscription.create({ data: { companyId, planId: plan.id, active: true } });
  const job = await database.job.create({
    data: {
      companyId,
      recruiterId: owner.id,
      categoryId: category.id,
      title: 'Fictional Node.js Developer',
      slug: randomUUID(),
      description: 'Build reliable Node.js APIs.',
      status: 'PUBLISHED',
      employmentType: 'FULL_TIME',
      workMode: 'REMOTE',
      minimumExperience: 2,
      worldwide: true,
      resumeRequired: false,
      deadline: new Date(Date.now() + 86400000),
      screeningQuestions: [
        {
          id: questionId,
          text: 'Describe a Node.js project.',
          type: 'SHORT_TEXT',
          required: true,
          options: [],
        },
      ],
      skills: { create: { skillId, requirement: 'REQUIRED' } },
    },
  });
  jobId = job.id;
  await database.candidateProfile.update({
    where: { userId: candidate.id },
    data: {
      headline: 'Backend developer',
      summary: 'Build Node.js services.',
      experienceYears: 3,
      country: 'IN',
      workModes: ['REMOTE'],
      employmentTypes: ['FULL_TIME'],
      skills: { create: { skillId } },
    },
  });
  const resume = await database.resume.create({
    data: {
      userId: candidate.id,
      name: 'Original resume.pdf',
      storageKey: `${randomUUID()}.pdf`,
      sha256: 'a'.repeat(64),
      size: 100,
      text: 'Fictional Test Account\nprivate@example.test\nSkills\nBuild Node.js services.',
    },
  });
  resumeId = resume.id;
  const response = await request(app)
    .post('/api/v1/applications')
    .set(auth(candidate.token))
    .send({
      jobId,
      resumeId,
      coverLetter: 'My original cover letter.',
      answers: [{ questionId, answer: 'Built Node.js APIs.' }],
      consent: true,
    });
  expect(response.status, response.text).toBe(201);
  applicationId = response.body.data.id;
  const second = await request(app)
    .post('/api/v1/applications')
    .set(auth(otherCandidate.token))
    .send({ jobId, answers: [{ questionId, answer: 'A different project.' }], consent: true });
  expect(second.status, second.text).toBe(201);
  secondId = second.body.data.id;
});
afterAll(async () => {
  if (owner)
    await database.aiTask.updateMany({
      where: { userId: owner.id, status: { in: ['PENDING', 'RUNNING'] } },
      data: { status: 'FAILED', lockedUntil: null, error: 'ISOLATED_TEST_COMPLETED' },
    });
  await database.$disconnect();
});
it('returns real counts, distinct people, safe projections and neutral unavailable evidence', async () => {
  const response = await list();
  expect(response.status, response.text).toBe(200);
  const d = response.body.data;
  expect(d.statistics.totalApplications).toBe(2);
  expect(d.statistics.uniqueCandidates).toBe(2);
  expect(d.counts.SUBMITTED).toBe(2);
  expect(Object.values(d.counts).reduce((a: number, b) => a + Number(b), 0)).toBe(2);
  const first = d.items.find((a: { id: string }) => a.id === applicationId);
  expect(first.relevanceScore).toBe(100);
  expect(first.professionalSource).toBe('AT_SUBMISSION');
  expect(d.items.find((a: { id: string }) => a.id === secondId).relevanceScore).toBeNull();
  expect(JSON.stringify(d)).not.toMatch(/passwordHash|storageKey|accessToken|emailVerifiedAt/);
});
it('filters and paginates on the server with stable ordering', async () => {
  expect((await list({ search: 'Node.js' })).body.data.pagination.total).toBe(2);
  const result = await list({
    minExperience: '2',
    skill: 'Node.js',
    workMode: 'REMOTE',
    minimumMatchScore: '80',
  });
  expect(result.body.data.items.map((a: { id: string }) => a.id)).toEqual([applicationId]);
  expect((await list({ status: 'HIRED' })).body.data.pagination.total).toBe(0);
  expect((await list({ search: "%'; DROP TABLE" })).status).toBe(200);
  expect((await list({ gender: 'male' })).status).toBe(422);
  expect((await list({ limit: '500' })).status).toBe(422);
});
it('rejects cross-company, unassigned and viewer writes without leaking applicant records', async () => {
  expect((await list({}, outsider.token)).status).toBe(404);
  expect((await list({}, recruiter.token)).body.data.pagination.total).toBe(0);
  expect(
    (
      await request(app)
        .get(`/api/v1/recruiters/applications/${applicationId}`)
        .set(auth(recruiter.token))
    ).status,
  ).toBe(404);
  expect(
    (await request(app).get(`/api/v1/resumes/${resumeId}/download`).set(auth(recruiter.token)))
      .status,
  ).toBe(404);
  const appRow = await applicationAccess(await actorFor(owner.token), applicationId);
  expect(
    (
      await request(app)
        .get(`/api/v1/conversations/${appRow.conversation!.id}/messages`)
        .set(auth(recruiter.token))
    ).status,
  ).toBe(404);
  await database.job.update({ where: { id: jobId }, data: { recruiterId: viewer.id } });
  const detail = await request(app)
    .get(`/api/v1/recruiters/applications/${applicationId}`)
    .set(auth(viewer.token));
  expect(detail.status).toBe(200);
  expect(detail.body.data.availableActions).toEqual([]);
  expect(
    (
      await request(app)
        .post(`/api/v1/applications/${applicationId}/notes`)
        .set(auth(viewer.token))
        .send({ text: 'Should fail.' })
    ).status,
  ).toBe(403);
  await database.job.update({ where: { id: jobId }, data: { recruiterId: owner.id } });
});
it('compares two to four authorized submissions for identical vacancy requirements only', async () => {
  const compare = (ids: string[], token = owner.token) =>
    request(app)
      .get('/api/v1/recruiters/applications/compare')
      .query({ companyId, ids: ids.join(',') })
      .set(auth(token));
  const response = await compare([applicationId, secondId]);
  expect(response.status, response.text).toBe(200);
  expect(response.body.data.items).toHaveLength(2);
  expect(response.body.data.items[0].candidate.name).toBe('Applicant 1');
  expect((await compare([applicationId])).status).toBe(422);
  expect((await compare([applicationId, applicationId])).status).toBe(422);
  expect((await compare([applicationId, secondId], recruiter.token)).status).toBe(404);
  const original = await database.application.findUniqueOrThrow({ where: { id: secondId } });
  await database.application.update({
    where: { id: secondId },
    data: { jobSnapshot: { ...(original.jobSnapshot as object), minimumExperience: 99 } },
  });
  expect((await compare([applicationId, secondId])).status).toBe(409);
  await database.application.update({
    where: { id: secondId },
    data: { jobSnapshot: original.jobSnapshot! },
  });
});
it('retains submitted profile, resume and question versions after later edits', async () => {
  await database.candidateProfile.update({
    where: { userId: candidate.id },
    data: { experienceYears: 50, headline: 'Changed after submission' },
  });
  await database.job.update({
    where: { id: jobId },
    data: { minimumExperience: 50, screeningQuestions: [] },
  });
  const detail = await request(app)
    .get(`/api/v1/recruiters/applications/${applicationId}`)
    .set(auth(owner.token));
  expect(detail.body.data.professional.experienceYears).toBe(3);
  expect(detail.body.data.submittedResume.id).toBe(resumeId);
  expect(detail.body.data.jobSnapshot.screeningQuestions[0].text).toBe(
    'Describe a Node.js project.',
  );
  expect(
    (await request(app).delete(`/api/v1/resumes/${resumeId}`).set(auth(candidate.token))).status,
  ).toBe(409);
  expect(
    (
      await request(app)
        .post(`/api/v1/recruiters/applications/${applicationId}/recalculate-match`)
        .set(auth(owner.token))
    ).body.data.matchScore,
  ).toBe(100);
});
it('can explicitly reassess current vacancy requirements while preserving submitted candidate facts', async () => {
  const recalc = (basis: string) =>
    request(app)
      .post(`/api/v1/recruiters/applications/${applicationId}/recalculate-match`)
      .set(auth(owner.token))
      .send({ basis });
  const current = await recalc('CURRENT_VACANCY');
  expect(current.status, current.text).toBe(200);
  expect(current.body.data.basis).toBe('CURRENT_VACANCY');
  expect(current.body.data.matchScore).toBeLessThan(100);
  const before = await database.application.findUniqueOrThrow({ where: { id: applicationId } });
  expect((before.professionalSnapshot as { experienceYears: number }).experienceYears).toBe(3);
  await database.job.update({ where: { id: jobId }, data: { minimumExperience: 51 } });
  const detail = await request(app)
    .get(`/api/v1/recruiters/applications/${applicationId}`)
    .set(auth(owner.token));
  expect(detail.body.data.analysisStatus).toBe('OUTDATED');
  expect(detail.body.data.relevanceScore).toBeNull();
  const sorted = await list({ sort: 'score-desc' });
  expect(sorted.status, sorted.text).toBe(200);
  expect(sorted.body.data.items).toHaveLength(2);
  expect(
    (await list({ analysis: 'outdated' })).body.data.items.map((a: { id: string }) => a.id),
  ).toContain(applicationId);
  const original = await recalc('SUBMISSION');
  expect(original.body.data.matchScore).toBe(100);
  expect(original.body.data.basis).toBe('SUBMISSION');
});
it('supports author-owned notes, audit and private candidate separation', async () => {
  const created = await request(app)
    .post(`/api/v1/applications/${applicationId}/notes`)
    .set(auth(owner.token))
    .send({ text: 'Review professional API project.' });
  expect(created.status).toBe(201);
  noteId = created.body.data.id;
  const changed = await request(app)
    .patch(`/api/v1/recruiters/applications/${applicationId}/notes/${noteId}`)
    .set(auth(owner.token))
    .send({ text: 'Updated professional observation.' });
  expect(changed.status).toBe(200);
  expect(
    (
      await request(app)
        .get(`/api/v1/applications/${applicationId}/notes`)
        .set(auth(candidate.token))
    ).status,
  ).toBe(403);
  const candidateView = await request(app)
    .get(`/api/v1/applications/${applicationId}`)
    .set(auth(candidate.token));
  expect(JSON.stringify(candidateView.body)).not.toContain('Updated professional observation');
  expect(await database.auditLog.count({ where: { resourceId: noteId } })).toBe(2);
  expect(
    (
      await request(app)
        .delete(`/api/v1/recruiters/applications/${applicationId}/notes/${noteId}`)
        .set(auth(owner.token))
    ).status,
  ).toBe(200);
});
it('enforces human state transitions and requires an interview record', async () => {
  const status = (value: string) =>
    request(app)
      .patch(`/api/v1/applications/${applicationId}/status`)
      .set(auth(owner.token))
      .send({ status: value });
  expect((await status('HIRED')).status).toBe(409);
  expect((await status('WITHDRAWN')).status).toBe(403);
  expect((await status('SHORTLISTED')).status).toBe(200);
  expect((await status('INTERVIEW_SCHEDULED')).status).toBe(409);
  const input = {
    applicationId,
    title: 'Fictional technical discussion',
    type: 'VIDEO',
    round: 'TECHNICAL',
    scheduledAt: new Date(Date.now() + 3600000).toISOString(),
    timezone: 'Asia/Kolkata',
    duration: 30,
  };
  const first = await request(app).post('/api/v1/interviews').set(auth(owner.token)).send(input);
  expect(first.status, first.text).toBe(201);
  const duplicate = await request(app)
    .post('/api/v1/interviews')
    .set(auth(owner.token))
    .send(input);
  expect(duplicate.body.data.id).toBe(first.body.data.id);
  expect(
    (await database.application.findUniqueOrThrow({ where: { id: applicationId } })).status,
  ).toBe('INTERVIEW_SCHEDULED');
  expect((await list()).body.data.statistics.interviewScheduled).toBe(1);
});
it('reuses named AI tasks without double billing and rechecks membership at result access', async () => {
  const current = await actorFor(owner.token);
  const a = await enqueueAiTask(current, { kind: 'APPLICATION_SUMMARY', applicationId });
  const b = await enqueueAiTask(current, { kind: 'APPLICATION_SUMMARY', applicationId });
  expect(a.id).toBe(b.id);
  const task = await database.aiTask.findUniqueOrThrow({ where: { id: a.id } });
  const serialized = JSON.stringify(task.input);
  expect(serialized).not.toContain(candidate.email);
  expect(serialized).not.toContain('private@example.test');
  expect(serialized).not.toContain('Fictional Test Account');
  expect(
    (await database.companyUsageCounter.findFirstOrThrow({ where: { companyId, metric: 'AI' } }))
      .count,
  ).toBe(1);
  await database.companyUsageCounter.updateMany({
    where: { companyId, metric: 'AI' },
    data: { count: 3 },
  });
  await expect(
    enqueueAiTask(current, { kind: 'APPLICATION_QUESTIONS', applicationId }),
  ).rejects.toMatchObject({ code: 'USAGE_LIMIT' });
  expect(await database.aiTask.count({ where: { userId: owner.id } })).toBe(1);
  await database.companyMembership.update({
    where: { userId_companyId: { userId: owner.id, companyId } },
    data: { active: false },
  });
  await expect(taskByOwner(owner.id, a.id)).rejects.toThrow();
  await database.companyMembership.update({
    where: { userId_companyId: { userId: owner.id, companyId } },
    data: { active: true },
  });
  expect(
    (await database.application.findUniqueOrThrow({ where: { id: applicationId } })).status,
  ).toBe('INTERVIEW_SCHEDULED');
});
it('rejects hallucinated or decision-oriented AI output and keeps numerical scoring untouched', async () => {
  const mock = (value: unknown): AiProvider => ({
    health: async () => ({ available: true, modelInstalled: true }),
    generate: async <T>(_i: string, _s: string, schema: z.ZodType<T>) => schema.parse(value),
  });
  const input = { source: 'Node.js', sourceHash: 'test' };
  await expect(
    executeAiTask(
      { kind: 'APPLICATION_SUMMARY', input },
      mock({
        facts: [{ text: 'Invented skill', evidence: 'Invented skill' }],
        clarificationQuestions: [],
      }),
    ),
  ).rejects.toThrow();
  await expect(
    executeAiTask(
      { kind: 'APPLICATION_QUESTIONS', input },
      mock({ factIndices: [], clarificationQuestions: ['What is your religion?'] }),
    ),
  ).rejects.toThrow();
  const result = await executeAiTask(
    { kind: 'APPLICATION_SUMMARY', input },
    mock({ factIndices: [0], clarificationQuestions: ['Describe a Node.js project.'] }),
  );
  expect(result).toMatchObject({ reviewRequired: true });
  expect(
    professionalAiSource(null, null, 'Private person\nAge 21\nprivate@example.test', []),
  ).not.toContain('private@example.test');
  expect((await database.application.findUniqueOrThrow({ where: { id: secondId } })).status).toBe(
    'SUBMITTED',
  );
});

it('deletes an authorized application and linked records while preserving the candidate and resume', async () => {
  expect((await request(app).delete(`/api/v1/applications/${applicationId}`).set(auth(outsider.token))).status).toBe(404);
  expect((await request(app).delete(`/api/v1/applications/${applicationId}`).set(auth(viewer.token))).status).toBe(403);
  const result = await request(app).delete(`/api/v1/applications/${applicationId}`).set(auth(owner.token));
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  expect(await database.application.findUnique({ where: { id: applicationId } })).toBeNull();
  expect(await database.conversation.count({ where: { applicationId } })).toBe(0);
  expect(await database.interview.count({ where: { applicationId } })).toBe(0);
  expect(await database.user.findUnique({ where: { id: candidate.id } })).not.toBeNull();
  expect(await database.resume.findUnique({ where: { id: resumeId } })).not.toBeNull();
});
