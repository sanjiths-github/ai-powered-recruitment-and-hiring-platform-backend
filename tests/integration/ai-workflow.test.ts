import { afterAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/app.js';
import { database } from '../../src/config/database.js';
import { ollama } from '../../src/modules/ai/providers/ollama.provider.js';
import { processOneAiTask } from '../../src/workers/ai.worker.js';
import { registerAccount, testTaxonomy, jobInput } from '../helpers.js';
const app = createApp();
afterAll(() => {
  vi.restoreAllMocks();
  return database.$disconnect();
});
it('reuses drafting work, persists an interview plan, scopes cache settings and revokes old task access on suspension', async () => {
  const owner = await registerAccount(app, 'RECRUITER');
  const candidate = await registerAccount(app, 'CANDIDATE');
  const company = await request(app)
    .post('/api/v1/companies')
    .auth(owner.token, { type: 'bearer' })
    .send({
      name: 'Fictional AI workflow',
      website: `https://${randomUUID()}.example.test`,
      industry: 'Technology',
      description: 'Synthetic evidence-grounded AI integration fixture.',
      country: 'IN',
    });
  const companyId = company.body.data.id as string;
  const draftBody = {
    kind: 'COMPANY_DESCRIPTION',
    companyId,
    text: 'Fictional AI workflow builds Node.js APIs and uses PostgreSQL. Its team works remotely.',
  };
  const post = (body: object) =>
    request(app).post('/api/v1/ai/tasks').auth(owner.token, { type: 'bearer' }).send(body);
  const draft = await post(draftBody),
    repeat = await post(draftBody);
  expect(draft.status).toBe(202);
  expect(repeat.body.data.taskId).toBe(draft.body.data.taskId);
  const mock = vi.spyOn(ollama, 'generate');
  mock.mockImplementation(async (_instruction, input, schema) => {
    if (!input.startsWith('{')) return schema.parse({ text: draftBody.text, suggestions: [] });
    const source = JSON.parse(input) as { questions: { id: string; category: string }[] };
    return schema.parse(
      Object.fromEntries(
        ['TECHNICAL', 'PRACTICAL', 'EXPERIENCE', 'BEHAVIORAL', 'CLARIFICATION'].map((category) => [
          category,
          source.questions
            .filter((q) => q.category === category)
            .slice(0, category === 'TECHNICAL' ? 2 : 1)
            .map((q) => q.id),
        ]),
      ),
    );
  });
  async function complete(id: string) {
    for (let n = 0; n < 30; n++) {
      const task = await database.aiTask.findUniqueOrThrow({ where: { id } });
      if (task.status === 'COMPLETED') return task;
      if (task.status === 'FAILED') throw new Error(task.error ?? 'Failed');
      await processOneAiTask();
    }
    throw new Error('Task did not complete.');
  }
  await complete(draft.body.data.taskId);
  expect((await post(draftBody)).body.data.taskId).toBe(draft.body.data.taskId);
  expect(mock).toHaveBeenCalledTimes(1);
  const capabilities = await request(app)
    .get('/api/v1/ai/capabilities')
    .auth(owner.token, { type: 'bearer' });
  expect(capabilities.status).toBe(200);
  expect(
    capabilities.body.data.tasks.some((t: { kind: string }) => t.kind === 'APPLICATION_QUESTIONS'),
  ).toBe(true);
  expect(
    (await database.companyUsageCounter.findFirstOrThrow({ where: { companyId, metric: 'AI' } }))
      .count,
  ).toBe(1);
  await database.recruiterProfile.update({
    where: { userId: owner.id },
    data: { approved: true, designation: 'QA Recruiter', phone: '+1-202-555-0100' },
  });
  await database.company.update({ where: { id: companyId }, data: { verification: 'VERIFIED' } });
  const category = await testTaxonomy();
  await request(app)
    .patch('/api/v1/candidates/me')
    .auth(candidate.token, { type: 'bearer' })
    .send({
      headline: 'Backend Developer',
      summary: 'Synthetic Node.js API experience.',
      experienceYears: 3,
      country: 'IN',
      visibility: 'PRIVATE',
      openToWork: false,
      workModes: ['REMOTE'],
      employmentTypes: ['FULL_TIME'],
      skills: ['Node.js', 'PostgreSQL'],
    });
  const job = await request(app)
    .post('/api/v1/jobs')
    .auth(owner.token, { type: 'bearer' })
    .send({ ...jobInput(companyId, category.id), resumeRequired: false });
  expect(job.status).toBe(201);
  expect(
    (
      await request(app)
        .patch(`/api/v1/jobs/${job.body.data.id}/status`)
        .auth(owner.token, { type: 'bearer' })
        .send({ status: 'PUBLISHED' })
    ).status,
  ).toBe(200);
  const application = await request(app)
    .post('/api/v1/applications')
    .auth(candidate.token, { type: 'bearer' })
    .send({ jobId: job.body.data.id, consent: true });
  expect(application.status).toBe(201);
  const body = {
    kind: 'APPLICATION_QUESTIONS',
    applicationId: application.body.data.id,
    round: 'TECHNICAL',
    duration: 45,
  };
  const queued = await post(body);
  expect(queued.status).toBe(202);
  const task = await complete(queued.body.data.taskId);
  expect(task.output).toMatchObject({
    interviewPlan: { durationMinutes: 45, round: 'TECHNICAL' },
    execution: { model: 'llama3.2:3b' },
  });
  expect((await post(body)).body.data.taskId).toBe(task.id);
  const different = await post({ ...body, duration: 30 });
  expect(different.body.data.taskId).not.toBe(task.id);
  await database.job.update({
    where: { id: job.body.data.id },
    data: { title: 'Updated Backend Developer' },
  });
  const recalculated = await request(app)
    .post(`/api/v1/recruiters/applications/${application.body.data.id}/recalculate-match`)
    .auth(owner.token, { type: 'bearer' })
    .send({ basis: 'CURRENT_VACANCY' });
  expect(recalculated.status).toBe(200);
  const updatedPlan = await post(body);
  expect(updatedPlan.body.data.taskId).not.toBe(task.id);
  // The old pending task is fenced against the changed source; the new task uses current requirements.
  for (let attempt = 0; attempt < 30; attempt++) {
    if (
      (await database.aiTask.findUniqueOrThrow({ where: { id: different.body.data.taskId } }))
        .status === 'FAILED'
    )
      break;
    await processOneAiTask();
  }
  expect(
    (await database.aiTask.findUniqueOrThrow({ where: { id: different.body.data.taskId } })).error,
  ).toBe('APPLICATION_SOURCE_CHANGED');
  const currentPlan = await complete(updatedPlan.body.data.taskId);
  expect(currentPlan.output).toMatchObject({
    interviewPlan: { role: 'Updated Backend Developer', requirementsBasis: 'CURRENT_VACANCY' },
  });
  await database.job.update({
    where: { id: job.body.data.id },
    data: { title: 'Changed again after analysis' },
  });
  expect((await post(body)).body.error.code).toBe('MATCH_OUTDATED');
  expect(
    (await database.application.findUniqueOrThrow({ where: { id: application.body.data.id } }))
      .status,
  ).toBe('SUBMITTED');
  await database.companyMembership.update({
    where: { userId_companyId: { userId: owner.id, companyId } },
    data: { active: false },
  });
  expect(
    (await request(app).get(`/api/v1/ai/tasks/${task.id}`).auth(owner.token, { type: 'bearer' }))
      .status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .get(`/api/v1/ai/tasks/${draft.body.data.taskId}`)
        .auth(owner.token, { type: 'bearer' })
    ).status,
  ).toBe(403);
  mock.mockRestore();
});
