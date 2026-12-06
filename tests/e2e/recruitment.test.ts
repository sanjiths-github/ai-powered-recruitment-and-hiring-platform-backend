// 1. Exercise the recruitment journey through HTTP and real authenticated Socket.IO connections.
import { afterAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { io as connect, type Socket } from 'socket.io-client';
import { createApp } from '../../src/app.js';
import { database } from '../../src/config/database.js';
import { initializeSockets } from '../../src/sockets/socket-server.js';
import { dispatchOutbox } from '../../src/workers/outbox.worker.js';
import { processOneAiTask } from '../../src/workers/ai.worker.js';
import { processOneMatchingTask } from '../../src/workers/job-matching.worker.js';
import { ollama } from '../../src/modules/ai/providers/ollama.provider.js';
import { textPdf } from '../../fixtures/pdf.js';
import { registerAccount, testTaxonomy, testPassword, jobInput } from '../helpers.js';

const app = createApp();
const server = http.createServer(app);
const io = initializeSockets(server);
const clients: Socket[] = [];

afterAll(async () => {
  vi.restoreAllMocks();
  for (const client of clients) client.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
  await database.$disconnect();
});

async function socket(url: string, token?: string) {
  const client = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false });
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    client.once('connect', () => resolve());
    client.once('connect_error', reject);
  });
  return client;
}

it('completes onboarding, source-reviewed AI drafts, matching, consented applications, durable chat and an interview', async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local server address.');
  const url = `http://127.0.0.1:${address.port}`;
  const category = await testTaxonomy();
  const recruiter = await registerAccount(app, 'RECRUITER');
  const candidate = await registerAccount(app, 'CANDIDATE');
  const outsider = await registerAccount(app, 'CANDIDATE');
  const adminEmail = `admin-${randomUUID()}@example.test`;
  await database.user.create({
    data: {
      email: adminEmail,
      name: 'Fictional Administrator',
      role: 'ADMIN',
      emailVerifiedAt: new Date(),
      passwordHash: await bcrypt.hash(testPassword, 12),
    },
  });
  const adminLogin = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: adminEmail, password: testPassword });
  const adminToken = adminLogin.body.data.accessToken as string;

  expect(
    (
      await request(app)
        .patch('/api/v1/recruiters/me')
        .auth(recruiter.token, { type: 'bearer' })
        .send({
          designation: 'Hiring Manager',
          biography: 'Recruiting for a fictional team.',
          phone: '+1-202-555-0100',
          experienceYears: 3,
          specialization: ['Backend'],
        })
    ).status,
  ).toBe(200);
  const createdCompany = await request(app)
    .post('/api/v1/companies')
    .auth(recruiter.token, { type: 'bearer' })
    .send({
      name: 'Fictional Journey Company',
      website: `https://${randomUUID()}.example.test`,
      industry: 'Software',
      description: 'A fictional recruitment company for end-to-end testing.',
      country: 'IN',
    });
  expect(createdCompany.status).toBe(201);
  const companyId = createdCompany.body.data.id as string;
  expect(
    (
      await request(app)
        .post(`/api/v1/companies/${companyId}/verification`)
        .auth(recruiter.token, { type: 'bearer' })
    ).status,
  ).toBe(201);
  expect(
    (
      await request(app)
        .patch(`/api/v1/admin/companies/${companyId}/verification`)
        .auth(adminToken, { type: 'bearer' })
        .send({ status: 'VERIFIED', reason: 'Approved fictional test evidence.' })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .patch(`/api/v1/admin/recruiters/${recruiter.id}/approval`)
        .auth(adminToken, { type: 'bearer' })
        .send({ approved: true })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .get('/api/v1/recruiters/me/onboarding')
        .auth(recruiter.token, { type: 'bearer' })
    ).body.data.status,
  ).toBe('COMPLETED');

  // 2. Mock only the model boundary; queue persistence and source checks remain real.
  const generatedJob = {
    jobTitle: 'Node.js Developer',
    description: 'Build Node.js services using PostgreSQL for our fictional backend team.',
    requiredSkills: [
      { name: 'Node.js', evidence: 'Node.js' },
      { name: 'PostgreSQL', evidence: 'PostgreSQL' },
    ],
    preferredSkills: [],
    suggestedSkills: [],
    missingFields: ['salary'],
  };
  const model = vi.spyOn(ollama, 'generate').mockResolvedValueOnce(generatedJob);
  const generation = await request(app)
    .post('/api/v1/ai/tasks')
    .auth(recruiter.token, { type: 'bearer' })
    .send({
      kind: 'JOB_DESCRIPTION',
      text: 'Hiring a Node.js developer with PostgreSQL experience.',
    });
  expect(generation.status).toBe(202);
  await processOneAiTask();
  const generated = await request(app)
    .get(`/api/v1/ai/tasks/${generation.body.data.taskId}`)
    .auth(recruiter.token, { type: 'bearer' });
  expect(generated.body.data.status).toBe('COMPLETED');
  const questionId = randomUUID();
  const input = {
    ...jobInput(companyId, category.id),
    description: generated.body.data.output.description,
    screeningQuestions: [
      {
        id: questionId,
        text: 'How many years of Node.js experience?',
        type: 'NUMBER',
        required: true,
        options: [],
      },
    ],
  };
  const createdJob = await request(app)
    .post('/api/v1/jobs')
    .auth(recruiter.token, { type: 'bearer' })
    .send(input);
  expect(createdJob.status).toBe(201);
  const jobId = createdJob.body.data.id as string;
  expect(
    (
      await request(app)
        .patch(`/api/v1/jobs/${jobId}/status`)
        .auth(recruiter.token, { type: 'bearer' })
        .send({ status: 'PUBLISHED' })
    ).status,
  ).toBe(200);
  const search = await request(app).get(
    `/api/v1/jobs?companyId=${companyId}&skills=nodejs,postgres&skillMatch=all`,
  );
  expect(search.body.data).toHaveLength(1);
  expect(
    (await request(app).get(`/api/v1/jobs?companyId=${companyId}&skills=wordpress`)).body.data,
  ).toHaveLength(0);
  expect(
    (await request(app).get(`/api/v1/jobs?companyId=${companyId}&q=Node.js`)).body.data,
  ).toHaveLength(1);

  const upload = await request(app)
    .post('/api/v1/resumes')
    .auth(candidate.token, { type: 'bearer' })
    .attach(
      'file',
      textPdf([
        'Fictional Candidate',
        'Node.js Developer',
        'Skills: Node.js, PostgreSQL, React',
        'I build services with Node.js and PostgreSQL.',
      ]),
      { filename: 'resume.pdf', contentType: 'application/pdf' },
    );
  expect(upload.status, JSON.stringify(upload.body)).toBe(201);
  const resumeId = upload.body.data.id as string;
  model.mockResolvedValueOnce({
    skills: [
      { name: 'Node.js', evidence: 'Node.js' },
      { name: 'PostgreSQL', evidence: 'PostgreSQL' },
    ],
    headline: 'Node.js Developer',
    experience: [],
    education: [],
  });
  const analysis = await request(app)
    .post('/api/v1/ai/tasks')
    .auth(candidate.token, { type: 'bearer' })
    .send({ kind: 'RESUME_ANALYSIS', resumeId });
  expect(analysis.status).toBe(202);
  await processOneAiTask();
  expect(
    (
      await request(app)
        .get(`/api/v1/ai/tasks/${analysis.body.data.taskId}`)
        .auth(outsider.token, { type: 'bearer' })
    ).status,
  ).toBe(404);
  const draft = await request(app)
    .get(`/api/v1/ai/tasks/${analysis.body.data.taskId}`)
    .auth(candidate.token, { type: 'bearer' });
  expect(draft.body.data.status).toBe('COMPLETED');
  expect(
    (await database.candidateProfile.findUniqueOrThrow({ where: { userId: candidate.id } }))
      .headline,
  ).toBe('');
  expect(
    (
      await request(app)
        .patch('/api/v1/candidates/me')
        .auth(candidate.token, { type: 'bearer' })
        .send({
          headline: draft.body.data.output.headline,
          summary: 'I build services with Node.js and PostgreSQL.',
          experienceYears: 3,
          country: 'IN',
          visibility: 'VERIFIED_RECRUITERS',
          openToWork: true,
          workModes: ['REMOTE'],
          employmentTypes: ['FULL_TIME'],
          skills: ['nodejs', 'postgres', 'React'],
        })
    ).status,
  ).toBe(200);
  // Candidate profile edits queue durable discovery work; process it before asserting stored results.
  await processOneMatchingTask();
  const recommendations = await request(app)
    .get('/api/v1/matches/jobs')
    .auth(candidate.token, { type: 'bearer' });
  expect(
    recommendations.body.data.find((item: { jobId: string }) => item.jobId === jobId).matchScore,
  ).toBe(100);
  const discovery = await request(app)
    .get(`/api/v1/matches/jobs/${jobId}/candidates`)
    .auth(recruiter.token, { type: 'bearer' });
  expect(discovery.body.data).toHaveLength(1);
  expect(discovery.body.data[0]).not.toHaveProperty('email');
  expect(discovery.body.data[0]).not.toHaveProperty('resume');
  const invitation = await request(app)
    .post('/api/v1/invitations')
    .auth(recruiter.token, { type: 'bearer' })
    .send({ candidateId: candidate.id, jobId, message: 'Please consider this role.' });
  expect(invitation.status).toBe(201);
  const retryInvitation = await request(app)
    .post('/api/v1/invitations')
    .auth(recruiter.token, { type: 'bearer' })
    .send({ candidateId: candidate.id, jobId, message: 'Please consider this role.' });
  expect(retryInvitation.status).toBe(201);
  expect(retryInvitation.body.data.id).toBe(invitation.body.data.id);
  expect(
    (
      await request(app)
        .patch(`/api/v1/invitations/${invitation.body.data.id}`)
        .auth(candidate.token, { type: 'bearer' })
        .send({ status: 'ACCEPTED' })
    ).status,
  ).toBe(200);
  expect(await database.application.count({ where: { candidateId: candidate.id, jobId } })).toBe(0);

  model.mockResolvedValueOnce({
    selectedSkills: ['Node.js', 'PostgreSQL'],
    sourceQuotes: ['I build services with Node.js and PostgreSQL.'],
  });
  const letter = await request(app)
    .post('/api/v1/ai/tasks')
    .auth(candidate.token, { type: 'bearer' })
    .send({ kind: 'COVER_LETTER', jobId, resumeId });
  expect(letter.status).toBe(202);
  await processOneAiTask();
  const cover = (
    await request(app)
      .get(`/api/v1/ai/tasks/${letter.body.data.taskId}`)
      .auth(candidate.token, { type: 'bearer' })
  ).body.data.output.text;
  const submission = {
    jobId,
    resumeId,
    coverLetter: cover,
    answers: [{ questionId, answer: 3 }],
    consent: true,
  };
  expect(
    (
      await request(app)
        .post('/api/v1/applications')
        .auth(candidate.token, { type: 'bearer' })
        .send({ ...submission, consent: false })
    ).status,
  ).toBe(422);
  expect(
    (
      await request(app)
        .post('/api/v1/applications')
        .auth(candidate.token, { type: 'bearer' })
        .send({ ...submission, answers: [] })
    ).status,
  ).toBe(422);
  expect(
    (
      await request(app)
        .post('/api/v1/applications')
        .auth(outsider.token, { type: 'bearer' })
        .send(submission)
    ).status,
  ).toBe(404);
  const submissions = await Promise.all([
    request(app)
      .post('/api/v1/applications')
      .auth(candidate.token, { type: 'bearer' })
      .send(submission),
    request(app)
      .post('/api/v1/applications')
      .auth(candidate.token, { type: 'bearer' })
      .send(submission),
  ]);
  expect(submissions.map((result) => result.status)).toEqual([201, 201]);
  expect(submissions[0].body.data.id).toBe(submissions[1].body.data.id);
  const applicationId = submissions[0].body.data.id as string;
  const conversationId = submissions[0].body.data.conversation.id as string;
  expect(
    (
      await request(app)
        .delete(`/api/v1/resumes/${resumeId}`)
        .auth(candidate.token, { type: 'bearer' })
    ).status,
  ).toBe(409);
  expect(
    (
      await request(app)
        .get(`/api/v1/resumes/${resumeId}/download`)
        .auth(recruiter.token, { type: 'bearer' })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .get(`/api/v1/conversations/${conversationId}/messages`)
        .auth(outsider.token, { type: 'bearer' })
    ).status,
  ).toBe(404);
  expect(
    (
      await request(app)
        .get(`/api/v1/applications/${applicationId}/notes`)
        .auth(candidate.token, { type: 'bearer' })
    ).status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .post(`/api/v1/applications/${applicationId}/notes`)
        .auth(recruiter.token, { type: 'bearer' })
        .send({ text: 'Private recruiting note.' })
    ).status,
  ).toBe(201);
  expect(
    (
      await request(app)
        .get(`/api/v1/applications/${applicationId}`)
        .auth(candidate.token, { type: 'bearer' })
    ).body.data,
  ).not.toHaveProperty('notes');

  // 3. Live sockets persist before broadcast, deduplicate retries and reject unrelated users.
  await expect(socket(url)).rejects.toThrow();
  const candidateSocket = await socket(url, candidate.token);
  const recruiterSocket = await socket(url, recruiter.token);
  const outsiderSocket = await socket(url, outsider.token);
  expect(
    (await outsiderSocket.timeout(5000).emitWithAck('conversation:join', { conversationId }))
      .success,
  ).toBe(false);
  expect(
    (await candidateSocket.timeout(5000).emitWithAck('conversation:join', { conversationId }))
      .success,
  ).toBe(true);
  const incoming = new Promise<{ text: string }>((resolve) =>
    candidateSocket.once('message:new', resolve),
  );
  const message = {
    conversationId,
    clientId: randomUUID(),
    text: 'Thank you for applying. Are you available for an interview?',
  };
  const sent = await recruiterSocket.timeout(5000).emitWithAck('message:send', message);
  expect(sent.success).toBe(true);
  const repeated = await recruiterSocket.timeout(5000).emitWithAck('message:send', message);
  expect(repeated.data.id).toBe(sent.data.id);
  await dispatchOutbox();
  expect((await incoming).text).toBe(message.text);
  expect(
    (await candidateSocket.timeout(5000).emitWithAck('message:read', { messageId: sent.data.id }))
      .success,
  ).toBe(true);
  expect(
    (
      await candidateSocket.timeout(5000).emitWithAck('message:send', {
        conversationId,
        clientId: randomUUID(),
        text: 'Yes, I am available.',
      })
    ).success,
  ).toBe(true);
  candidateSocket.disconnect();
  const history = await request(app)
    .get(`/api/v1/conversations/${conversationId}/messages`)
    .auth(candidate.token, { type: 'bearer' });
  expect(history.body.data).toHaveLength(2);
  expect(
    history.body.data.find((item: { id: string }) => item.id === sent.data.id).receipts[0].readAt,
  ).toBeTruthy();
  const report = await request(app)
    .post('/api/v1/reports')
    .auth(candidate.token, { type: 'bearer' })
    .send({
      targetType: 'MESSAGE',
      targetId: sent.data.id,
      reason: 'OTHER',
      details: 'Fictional report to verify narrowly scoped moderation.',
    });
  expect(report.status).toBe(201);
  const evidence = await request(app)
    .get(`/api/v1/reports/${report.body.data.id}/evidence`)
    .auth(adminToken, { type: 'bearer' });
  expect(evidence.body.data.text).toBe(message.text);
  expect(evidence.body.data).not.toHaveProperty('conversation');
  expect(
    await database.auditLog.count({
      where: { action: 'REPORT_EVIDENCE_ACCESSED', resourceId: report.body.data.id },
    }),
  ).toBe(1);

  // Editing a vacancy cannot rewrite what the candidate consented to submit.
  expect(
    (
      await request(app)
        .patch(`/api/v1/jobs/${jobId}/status`)
        .auth(recruiter.token, { type: 'bearer' })
        .send({ status: 'PAUSED' })
    ).status,
  ).toBe(200);
  const newDescription =
    'Updated requirements for this fictional vacancy, confirmed after the original application.';
  expect(
    (
      await request(app)
        .put(`/api/v1/jobs/${jobId}`)
        .auth(recruiter.token, { type: 'bearer' })
        .send({ ...input, description: newDescription })
    ).status,
  ).toBe(200);
  const original = await database.application.findUniqueOrThrow({ where: { id: applicationId } });
  expect(original.jobSnapshot).toMatchObject({ description: input.description });

  expect(
    (
      await request(app)
        .patch(`/api/v1/applications/${applicationId}/status`)
        .auth(recruiter.token, { type: 'bearer' })
        .send({ status: 'SHORTLISTED' })
    ).status,
  ).toBe(200);
  const interview = await request(app)
    .post('/api/v1/interviews')
    .auth(recruiter.token, { type: 'bearer' })
    .send({
      applicationId,
      title: 'Backend discussion',
      type: 'TECHNICAL',
      scheduledAt: new Date(Date.now() + 3 * 86400000).toISOString(),
      timezone: 'Asia/Kolkata',
      duration: 45,
      meetingUrl: 'https://meeting.example.test/demo',
    });
  expect(interview.status).toBe(201);
  expect(
    (
      await request(app)
        .patch(`/api/v1/interviews/${interview.body.data.id}/respond`)
        .auth(candidate.token, { type: 'bearer' })
        .send({ status: 'CONFIRMED' })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .get('/api/v1/analytics/recruiter')
        .auth(recruiter.token, { type: 'bearer' })
    ).body.data.totalApplications,
  ).toBe(1);
  expect(
    (await request(app).get('/api/v1/admin/statistics').auth(adminToken, { type: 'bearer' })).body
      .data.applications,
  ).toBe(1);
  expect(
    (await request(app).get('/api/v1/notifications').auth(candidate.token, { type: 'bearer' })).body
      .unreadCount,
  ).toBeGreaterThan(0);
  expect(model).toHaveBeenCalledTimes(3);
  const disconnected = new Promise<void>((resolve) =>
    recruiterSocket.once('disconnect', () => resolve()),
  );
  expect(
    (await request(app).post('/api/v1/auth/logout').auth(recruiter.token, { type: 'bearer' }))
      .status,
  ).toBe(200);
  await dispatchOutbox();
  await disconnected;
}, 45000);
