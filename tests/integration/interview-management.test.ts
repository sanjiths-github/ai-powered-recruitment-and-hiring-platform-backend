// Isolated PostgreSQL workflow: two recruiters, two vacancies and candidate privacy.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/app.js';
import { database } from '../../src/config/database.js';
import { env } from '../../src/config/env.js';
import { actorFor, registerAccount, testTaxonomy } from '../helpers.js';
import { beginGoogle, finishGoogle } from '../../src/modules/integrations/google/google.service.js';
import {
  encryptGoogle,
  decryptGoogle,
} from '../../src/modules/integrations/google/google.crypto.js';
import { availabilityGateway } from '../../src/modules/integrations/google/google.availability.js';
import {
  calendarGateway,
  processOneCalendarTask,
} from '../../src/modules/integrations/google/calendar-sync.worker.js';
import {
  interviewAiRequest,
  interviewAiSource,
} from '../../src/modules/interviews/interview-ai.service.js';
import { processInterviewReminders } from '../../src/modules/interviews/interview-reminder.worker.js';
import { mobileLaunchUrl, claimMobileLaunch, isMobileCallback } from '../../src/modules/integrations/google/google.mobile.js';

const app = createApp();
let owner: Awaited<ReturnType<typeof registerAccount>>;
let colleague: typeof owner;
let outsider: typeof owner;
let candidate: typeof owner;
let secondCandidate: typeof owner;
let companyId: string, applicationId: string, secondApplicationId: string, interviewId: string;
const start = new Date(Date.now() + 3 * 86400000).toISOString();
const call = (
  user: typeof owner,
  method: 'get' | 'post' | 'patch' | 'put',
  url: string,
  body?: object,
) => {
  const r = request(app)[method](`/api/v1${url}`).auth(user.token, { type: 'bearer' });
  return body ? r.send(body) : r;
};
const schedule = (id = applicationId, scheduledAt = start) => ({
  applicationId: id,
  creationKey: randomUUID(),
  title: 'Fictional technical interview',
  provider: 'OTHER',
  round: 'TECHNICAL',
  scheduledAt,
  timezone: 'Asia/Kolkata',
  duration: 45,
  panelIds: [colleague.id],
});

beforeAll(async () => {
  owner = await registerAccount(app, 'RECRUITER');
  colleague = await registerAccount(app, 'RECRUITER');
  outsider = await registerAccount(app, 'RECRUITER');
  candidate = await registerAccount(app, 'CANDIDATE');
  secondCandidate = await registerAccount(app, 'CANDIDATE');
  const company = await database.company.create({
    data: {
      name: 'Fictional Interview Team',
      slug: randomUUID(),
      domain: `${randomUUID()}.example.test`,
      website: 'https://example.test',
      industry: 'Testing',
      description: 'Isolated interview workflow fixture.',
      country: 'IN',
      verification: 'VERIFIED',
      memberships: {
        create: [
          { userId: owner.id, role: 'OWNER' },
          { userId: colleague.id, role: 'RECRUITER' },
        ],
      },
    },
  });
  companyId = company.id;
  const category = await testTaxonomy();
  for (const [user, person, title] of [
    [owner, candidate, 'Node.js Developer'],
    [colleague, secondCandidate, 'React Developer'],
  ] as const) {
    const job = await database.job.create({
      data: {
        companyId,
        recruiterId: user.id,
        createdById: user.id,
        categoryId: category.id,
        title,
        slug: randomUUID(),
        description: 'Fictional professional vacancy.',
        status: 'PUBLISHED',
        deadline: new Date(Date.now() + 30 * 86400000),
      },
    });
    const application = await database.application.create({
      data: {
        jobId: job.id,
        candidateId: person.id,
        assignedRecruiterId: user.id,
        jobSnapshot: { title },
        consentAt: new Date(),
        status: 'SHORTLISTED',
      },
    });
    if (user.id === owner.id) applicationId = application.id;
    else secondApplicationId = application.id;
  }
}, 30000);
afterAll(async () => {
  vi.restoreAllMocks();
  await database.$disconnect();
});

it('schedules once, separates audiences, protects company boundaries and blocks concurrent overlap', async () => {
  const ready = await call(owner, 'get', `/recruiters/interviews/context?companyId=${companyId}`);
  expect(ready.status).toBe(200);
  expect(
    ready.body.data.applicants.find((a: { id: string }) => a.id === applicationId),
  ).toMatchObject({
    status: 'SHORTLISTED',
    candidate: { name: 'Fictional Test Account' },
    interviews: [],
  });
  const ownOnly = await call(
    colleague,
    'get',
    `/recruiters/interviews/context?companyId=${companyId}`,
  );
  expect(ownOnly.body.data.applicants.map((a: { id: string }) => a.id)).toEqual([
    secondApplicationId,
  ]);
  const body = schedule();
  const created = await call(owner, 'post', '/recruiters/interviews', body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  interviewId = created.body.data.id;
  const scheduledContext = await call(
    owner,
    'get',
    `/recruiters/interviews/context?companyId=${companyId}`,
  );
  expect(
    scheduledContext.body.data.applicants.find((a: { id: string }) => a.id === applicationId)
      .interviews,
  ).toEqual([{ id: interviewId }]);
  expect((await call(owner, 'post', '/recruiters/interviews', body)).body.data.id).toBe(
    interviewId,
  );
  expect(await database.interview.count({ where: { creationKey: body.creationKey } })).toBe(1);
  const detail = await call(candidate, 'get', `/candidates/interviews/${interviewId}`);
  expect(detail.status).toBe(200);
  for (const privateField of ['scoreWeights', 'emailDelivery', 'canManage'])
    expect(detail.body.data).not.toHaveProperty(privateField);
  expect((await call(secondCandidate, 'get', `/candidates/interviews/${interviewId}`)).status).toBe(
    404,
  );
  expect((await call(outsider, 'get', `/recruiters/interviews/${interviewId}`)).status).toBe(404);
  expect(
    (
      await call(colleague, 'post', `/recruiters/interviews/${interviewId}/cancel`, {
        revision: 1,
        reason: 'Not authorized manager',
      })
    ).status,
  ).toBe(403);
  expect(
    (await call(colleague, 'post', '/recruiters/interviews', schedule(secondApplicationId))).status,
  ).toBe(409);
  const simultaneous = await Promise.all(
    [0, 1].map(() =>
      call(
        colleague,
        'post',
        '/recruiters/interviews',
        schedule(
          secondApplicationId,
          new Date(new Date(start).getTime() + 2 * 3600000).toISOString(),
        ),
      ),
    ),
  );
  expect(simultaneous.map((r) => r.status).sort()).toEqual([201, 409]);
});

it('records RSVP independently, rejects stale edits, keeps notes private and calculates evidence coverage', async () => {
  expect(
    (await call(candidate, 'post', `/candidates/interviews/${interviewId}/accept`, {})).status,
  ).toBe(200);
  expect(
    (await database.interview.findUniqueOrThrow({ where: { id: interviewId } })).candidateResponse,
  ).toBe('ACCEPTED');
  expect(
    (
      await call(owner, 'post', `/recruiters/interviews/${interviewId}/reschedule`, {
        scheduledAt: new Date(new Date(start).getTime() + 4 * 3600000).toISOString(),
        timezone: 'UTC',
        duration: 30,
        reason: 'Candidate requested later time',
        revision: 99,
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await call(owner, 'post', `/recruiters/interviews/${interviewId}/notes`, {
        text: 'Private professional note',
      })
    ).status,
  ).toBe(201);
  expect(
    (await call(colleague, 'get', `/recruiters/interviews/${interviewId}/notes`)).body.data,
  ).toEqual([]);
  const ratings = ['technical', 'problemSolving', 'experience', 'communication', 'practical'].map(
    (key) => ({
      key,
      rating: key === 'technical' ? 4 : null,
      evidence: key === 'technical' ? 'Explained event loop correctly.' : '',
    }),
  );
  const feedback = await call(colleague, 'post', `/recruiters/interviews/${interviewId}/feedback`, {
    ratings,
    observations: 'Professional observed evidence only.',
  });
  expect(feedback.status).toBe(200);
  expect(feedback.body.data).toMatchObject({ score: 80, coverage: 30 });
  expect(
    (
      await call(owner, 'put', `/recruiters/interviews/${interviewId}/scorecard`, {
        weights: {
          technical: 20,
          problemSolving: 20,
          experience: 20,
          communication: 20,
          practical: 20,
        },
      })
    ).status,
  ).toBe(409);
  const actor = await actorFor(candidate.token);
  await expect(
    interviewAiSource(
      actor,
      interviewAiRequest.parse({ kind: 'INTERVIEW_ASSIST', interviewId, taskType: 'QUESTIONS' }),
    ),
  ).rejects.toMatchObject({ code: 'AI_AUDIENCE_FORBIDDEN' });
  const practice = await interviewAiSource(
    actor,
    interviewAiRequest.parse({
      kind: 'INTERVIEW_ASSIST',
      interviewId,
      taskType: 'CANDIDATE_PRACTICE',
    }),
  );
  expect(JSON.parse(practice.source).feedback).toEqual([]);
  expect(practice.source).not.toContain('Private professional note');
});

it('uses exact OAuth callback, rejects expired, replayed and wrong-browser state, and binds encryption', async () => {
  const previous = {
    id: env.GOOGLE_CLIENT_ID,
    secret: env.GOOGLE_CLIENT_SECRET,
    key: env.GOOGLE_TOKEN_ENCRYPTION_KEY,
  };
  Object.assign(env, {
    GOOGLE_CLIENT_ID: 'fictional.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'fictional-only',
    GOOGLE_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
  });
  try {
    const actor = await actorFor(owner.token),
      begun = await beginGoogle(actor, companyId),
      url = new URL(begun.url);
    expect(url.searchParams.get('redirect_uri')).toBe(env.GOOGLE_REDIRECT_URI);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const state = url.searchParams.get('state')!;
    const ticket = new URL(mobileLaunchUrl(begun)).searchParams.get('ticket')!;
    const mobile = await claimMobileLaunch(ticket);
    expect(isMobileCallback(mobile.callback, state)).toBe(true);
    expect(isMobileCallback(mobile.callback, 'another-state')).toBe(false);
    expect(new URL(mobile.url).searchParams.get('state')).toBe(state);
    await expect(claimMobileLaunch(ticket)).rejects.toMatchObject({ code: 'OAUTH_STATE_INVALID' });
    await expect(finishGoogle(state, 'fictional', 'wrong-browser')).rejects.toMatchObject({
      code: 'OAUTH_STATE_INVALID',
    });
    await database.googleOAuthState.updateMany({
      where: { userId: owner.id },
      data: { expiresAt: new Date(0) },
    });
    await expect(finishGoogle(state, 'fictional', begun.browser)).rejects.toMatchObject({
      code: 'OAUTH_STATE_INVALID',
    });
    await database.googleOAuthState.updateMany({
      where: { userId: owner.id },
      data: { expiresAt: new Date(Date.now() + 60000), usedAt: new Date() },
    });
    await expect(finishGoogle(state, 'fictional', begun.browser)).rejects.toMatchObject({
      code: 'OAUTH_STATE_INVALID',
    });
    const encrypted = encryptGoogle('fictional-refresh', `${owner.id}:${companyId}`);
    expect(encrypted).not.toContain('fictional-refresh');
    expect(decryptGoogle(encrypted, `${owner.id}:${companyId}`)).toBe('fictional-refresh');
    expect(() => decryptGoogle(encrypted, `${colleague.id}:${companyId}`)).toThrow();
  } finally {
    Object.assign(env, {
      GOOGLE_CLIENT_ID: previous.id,
      GOOGLE_CLIENT_SECRET: previous.secret,
      GOOGLE_TOKEN_ENCRYPTION_KEY: previous.key,
    });
  }
});

it('supports private attachment-only messages and authorized replies without cross-thread access', async () => {
  const conversation = await database.conversation.create({
    data: {
      applicationId,
      companyId,
      candidateId: candidate.id,
      assignedRecruiterId: owner.id,
      participants: { create: [{ userId: owner.id }, { userId: candidate.id }] },
    },
  });
  const other = await database.conversation.create({
    data: {
      applicationId: secondApplicationId,
      companyId,
      candidateId: secondCandidate.id,
      assignedRecruiterId: colleague.id,
      participants: { create: [{ userId: colleague.id }, { userId: secondCandidate.id }] },
    },
  });
  const upload = await request(app)
    .post(`/api/v1/conversations/${conversation.id}/attachments`)
    .auth(candidate.token, { type: 'bearer' })
    .attach('file', Buffer.from('RIFF0000WEBPVP8 fictional bytes'), {
      filename: 'fixture.webp',
      contentType: 'image/webp',
    });
  expect(upload.status, JSON.stringify(upload.body)).toBe(201);
  const body = { clientId: randomUUID(), attachmentIds: [upload.body.data.id] };
  const sent = await call(candidate, 'post', `/conversations/${conversation.id}/messages`, body);
  expect(sent.status).toBe(201);
  expect(
    (await call(candidate, 'post', `/conversations/${conversation.id}/messages`, body)).body.data
      .id,
  ).toBe(sent.body.data.id);
  expect((await call(owner, 'get', `/message-attachments/${upload.body.data.id}`)).status).toBe(
    200,
  );
  expect((await call(colleague, 'get', `/message-attachments/${upload.body.data.id}`)).status).toBe(
    404,
  );
  expect(
    (
      await call(owner, 'post', `/conversations/${conversation.id}/messages`, {
        clientId: randomUUID(),
        text: 'Reviewed the submitted document.',
        replyToId: sent.body.data.id,
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await call(colleague, 'post', `/conversations/${other.id}/messages`, {
        clientId: randomUUID(),
        text: 'Cross-thread reference must fail.',
        replyToId: sent.body.data.id,
      })
    ).status,
  ).toBe(404);
  const sharedInterview = await call(colleague, 'get', `/recruiters/interviews/${interviewId}`);
  expect(sharedInterview.status).toBe(200);
  expect(sharedInterview.body.data.conversationId).toBeNull();
});

it('uses stable Google event IDs, avoids duplicate invites on retry, patches reschedules and cancels safely', async () => {
  const connection = await database.googleOAuthConnection.create({
    data: {
      userId: owner.id,
      companyId,
      googleSubject: 'fictional-google',
      email: owner.email,
      status: 'CONNECTED',
      scopes: [],
    },
  });
  vi.spyOn(availabilityGateway, 'query').mockResolvedValue({ status: 'AVAILABLE', busy: [] });
  let event: Record<string, unknown> | null = null;
  vi.spyOn(calendarGateway, 'get').mockImplementation(async () => event);
  const insert = vi.spyOn(calendarGateway, 'insert').mockImplementation(async (_c, _cal, body) => {
    event = {
      ...body,
      etag: 'fictional-etag',
      hangoutLink: 'https://meet.google.com/fictional-test',
      status: 'confirmed',
    };
    return event;
  });
  const patch = vi
    .spyOn(calendarGateway, 'patch')
    .mockImplementation(async (_c, _cal, _id, body) => {
      event = { ...event, ...body };
      return event;
    });
  const cancel = vi.spyOn(calendarGateway, 'cancel').mockResolvedValue();
  const body = {
    ...schedule(applicationId, new Date(new Date(start).getTime() + 6 * 3600000).toISOString()),
    panelIds: [],
    provider: 'GOOGLE_MEET',
    sendCalendarInvites: true,
    sendPlatformEmail: true,
  };
  const created = await call(owner, 'post', '/recruiters/interviews', body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.data.id;
  await processOneCalendarTask();
  expect(insert).toHaveBeenCalledTimes(1);
  expect((await database.interview.findUniqueOrThrow({ where: { id } })).syncStatus).toBe('SYNCED');
  await processInterviewReminders();
  expect(
    await database.interviewReminder.count({
      where: { interviewId: id, minutes: -1, status: 'MOCK_DELIVERED' },
    }),
  ).toBe(1);
  await call(owner, 'post', `/recruiters/interviews/${id}/sync`, {});
  await processOneCalendarTask();
  expect(insert).toHaveBeenCalledTimes(1);
  expect(patch).not.toHaveBeenCalled();
  const moved = await call(owner, 'post', `/recruiters/interviews/${id}/reschedule`, {
    scheduledAt: new Date(new Date(start).getTime() + 8 * 3600000).toISOString(),
    timezone: 'UTC',
    duration: 45,
    reason: 'Reviewed new interview time',
    revision: 1,
  });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  await processOneCalendarTask();
  expect(patch).toHaveBeenCalledTimes(1);
  await processInterviewReminders();
  expect(
    (
      await call(owner, 'post', `/recruiters/interviews/${id}/cancel`, {
        revision: 2,
        reason: 'Fictional test concluded',
      })
    ).status,
  ).toBe(200);
  await processOneCalendarTask();
  expect(cancel).toHaveBeenCalledTimes(1);
  await processInterviewReminders();
  expect(
    await database.interviewReminder.count({
      where: { interviewId: id, minutes: -1, status: 'MOCK_DELIVERED' },
    }),
  ).toBe(3);
  expect((await database.interview.findUniqueOrThrow({ where: { id } })).syncStatus).toBe(
    'CANCELLED',
  );
  expect(
    await database.interviewReminder.count({ where: { interviewId: id, status: 'PENDING' } }),
  ).toBe(0);
  expect(
    (await database.application.findUniqueOrThrow({ where: { id: applicationId } })).status,
  ).toBe('INTERVIEW_SCHEDULED');
  await database.companyMembership.update({
    where: { userId_companyId: { userId: colleague.id, companyId } },
    data: { active: false },
  });
  expect((await call(colleague, 'get', `/recruiters/interviews/${interviewId}`)).status).toBe(403);
  expect(connection.id).toBeTruthy();
});
