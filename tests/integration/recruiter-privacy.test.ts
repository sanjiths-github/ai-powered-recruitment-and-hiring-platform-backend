// Two recruiters, separate vacancies and candidate-specific private communication.
import { afterAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { io as connect, type Socket } from 'socket.io-client';
import { createApp } from '../../src/app.js';
import { database } from '../../src/config/database.js';
import { initializeSockets, emitToUser } from '../../src/sockets/socket-server.js';
import { conversationAiSource } from '../../src/modules/ai/private-recruitment-ai.js';
import { assertApplicationTaskAccess } from '../../src/modules/ai/ai.service.js';
import { actorFor, registerAccount, testTaxonomy, jobInput } from '../helpers.js';
import { textPdf } from '../../fixtures/pdf.js';
import { ollama } from '../../src/modules/ai/providers/ollama.provider.js';
import { processOneAiTask } from '../../src/workers/ai.worker.js';

const app = createApp(),
  server = http.createServer(app),
  sockets = initializeSockets(server),
  clients: Socket[] = [];
afterAll(async () => {
  vi.restoreAllMocks();
  for (const c of clients) c.disconnect();
  await new Promise<void>((resolve) => sockets.close(() => resolve()));
  await database.$disconnect();
});
it('enforces recruiter identities, message epochs, private AI, attachments, assignment and explicit history handover', async () => {
  const a = await registerAccount(app, 'RECRUITER'),
    b = await registerAccount(app, 'RECRUITER'),
    c1 = await registerAccount(app, 'CANDIDATE'),
    c2 = await registerAccount(app, 'CANDIDATE');
  const call = (token: string, method: 'get' | 'post' | 'patch', url: string, body?: object) => {
    const r = request(app)[method](`/api/v1${url}`).auth(token, { type: 'bearer' });
    return body ? r.send(body) : r;
  };
  const company = await call(a.token, 'post', '/companies', {
    name: 'Fictional Private Hiring',
    website: `https://${randomUUID()}.example.test`,
    industry: 'Technology',
    description: 'Synthetic two-recruiter workflow for explicit conversation privacy.',
    country: 'IN',
  });
  const companyId = company.body.data.id as string;
  await database.company.update({ where: { id: companyId }, data: { verification: 'VERIFIED' } });
  await database.companyMembership.create({ data: { userId: b.id, companyId, role: 'RECRUITER' } });
  await database.recruiterProfile.update({
    where: { userId: a.id },
    data: { approved: true, designation: 'Owner Recruiter', phone: '+1-202-555-0100' },
  });
  for (const user of [a, b]) {
    const profile = {
      companyId,
      name: user === a ? 'Fictional Recruiter A' : 'Fictional Recruiter B',
      headline: 'Technical recruiter',
      designation: user === a ? 'Hiring Lead' : 'Engineering Recruiter',
      biography: 'Fictional professional profile for local testing.',
      experienceYears: 6,
      recruitmentYears: 4,
      specialization: ['Engineering'],
      location: 'Kochi',
      linkedin: '',
      publicFields: ['name', 'designation', 'biography', 'experienceYears'],
    };
    expect((await call(user.token, 'patch', '/recruiters/me/profile', profile)).status).toBe(200);
    expect(
      (await call(user.token, 'patch', '/recruiters/me/profile', { ...profile, role: 'OWNER' }))
        .status,
    ).toBe(422);
    const publicProfile = await request(app).get(
      `/api/v1/public/recruiters/${user.id}?companyId=${companyId}`,
    );
    expect(publicProfile.status).toBe(200);
    expect(publicProfile.body.data).not.toHaveProperty('email');
    expect(publicProfile.body.data).not.toHaveProperty('phone');
    expect(publicProfile.body.data).not.toHaveProperty('role');
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYuoAAAAASUVORK5CYII=',
      'base64',
    );
    expect(
      (
        await request(app)
          .post('/api/v1/recruiters/me/avatar')
          .auth(user.token, { type: 'bearer' })
          .attach('file', png, { filename: 'fictional-avatar.png', contentType: 'image/png' })
      ).status,
    ).toBe(201);
    expect((await call(user.token, 'get', '/recruiters/me/avatar')).status).toBe(200);
    expect(
      (
        await request(app)
          .post('/api/v1/recruiters/me/cover')
          .auth(user.token, { type: 'bearer' })
          .attach('file', png, { filename: 'fictional-cover.png', contentType: 'image/png' })
      ).status,
    ).toBe(201);
    expect((await call(user.token, 'get', '/recruiters/me/cover')).status).toBe(200);
    expect(
      (
        await request(app).get(
          `/api/v1/public/recruiters/${user.id}/image/cover?companyId=${companyId}`,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await call(user.token, 'patch', '/recruiters/me/profile', {
          ...profile,
          publicFields: [...profile.publicFields, 'cover'],
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app).get(
          `/api/v1/public/recruiters/${user.id}/image/cover?companyId=${companyId}`,
        )
      ).status,
    ).toBe(200);
  }
  const category = await testTaxonomy();
  const create = async (user: typeof a, title: string) => {
    const result = await call(user.token, 'post', '/jobs', {
      ...jobInput(companyId, category.id),
      title,
      resumeRequired: false,
    });
    expect(result.status).toBe(201);
    expect(
      (
        await call(user.token, 'patch', `/jobs/${result.body.data.id}/status`, {
          status: 'PUBLISHED',
        })
      ).status,
    ).toBe(200);
    return result.body.data.id as string;
  };
  const node = await create(a, 'Node.js Developer'),
    react = await create(b, 'React Developer');
  const publicJob = await request(app).get(`/api/v1/jobs/${react}`);
  expect(publicJob.body.data.responsibleRecruiter.name).toBe('Fictional Recruiter B');
  expect(publicJob.body.data).not.toHaveProperty('recruiter');
  const assigned = await call(
    b.token,
    'get',
    `/recruiters/jobs?companyId=${companyId}&ownership=assigned-to-me`,
  );
  expect(assigned.body.data.items.map((j: { id: string }) => j.id)).toEqual([react]);
  const apply = async (user: typeof c1, jobId: string) => {
    const response = await call(user.token, 'post', '/applications', { jobId, consent: true });
    expect(response.status).toBe(201);
    return response.body.data as { id: string; conversation: { id: string } };
  };
  const an = await apply(c1, node),
    ar = await apply(c2, react),
    cross = await apply(c1, react);
  expect(an.conversation.id).not.toBe(cross.conversation.id);
  const conv = ar.conversation.id;
  const upload = await request(app)
    .post(`/api/v1/conversations/${conv}/attachments`)
    .auth(c2.token, { type: 'bearer' })
    .attach('file', textPdf(['Fictional private PDF']), {
      filename: 'private.pdf',
      contentType: 'application/pdf',
    });
  expect(upload.status).toBe(201);
  const attachmentId = upload.body.data.id as string;
  expect((await call(a.token, 'get', `/message-attachments/${attachmentId}`)).status).toBe(404);
  const sent = await call(c2.token, 'post', `/conversations/${conv}/messages`, {
    clientId: randomUUID(),
    text: 'Private React discussion before reassignment.',
    attachmentIds: [attachmentId],
  });
  expect(sent.status).toBe(201);
  expect((await call(b.token, 'get', `/message-attachments/${attachmentId}`)).status).toBe(200);
  expect((await call(a.token, 'get', `/conversations/${conv}/messages`)).status).toBe(404);
  const ownerInbox = await call(a.token, 'get', '/conversations');
  expect(
    (await call(a.token, 'get', `/conversations?conversationId=${conv}`)).body.data,
  ).toHaveLength(0);
  expect(
    (await call(b.token, 'get', `/conversations?applicationId=${ar.id}`)).body.data,
  ).toHaveLength(1);
  expect(ownerInbox.body.data.some((c: { id: string }) => c.id === conv)).toBe(false);
  const bInbox = await call(b.token, 'get', '/conversations');
  expect(bInbox.body.data.find((c: { id: string }) => c.id === conv).unreadCount).toBe(1);
  expect(
    (
      await call(a.token, 'post', '/ai/tasks', {
        kind: 'CONVERSATION_SUMMARY',
        conversationId: conv,
      })
    ).status,
  ).toBe(404);
  const source = await conversationAiSource(await actorFor(b.token), conv);
  expect(source.source).toContain('Private React discussion');
  expect(source.source).not.toContain(c2.email);
  const queued = await call(b.token, 'post', '/ai/tasks', {
    kind: 'CONVERSATION_SUMMARY',
    conversationId: conv,
  });
  expect(queued.status).toBe(202);
  const task = await database.aiTask.findUniqueOrThrow({ where: { id: queued.body.data.taskId } });
  const model = vi
    .spyOn(ollama, 'generate')
    .mockImplementation(async (_instruction, source, schema) => {
      const input = JSON.parse(source) as { messages: { id: string }[] };
      return schema.parse({ selectedIds: [input.messages[0].id] });
    });
  for (let n = 0; n < 30; n++) {
    if (
      (await database.aiTask.findUniqueOrThrow({ where: { id: task.id } })).status === 'COMPLETED'
    )
      break;
    await processOneAiTask();
  }
  expect((await database.aiTask.findUniqueOrThrow({ where: { id: task.id } })).status).toBe(
    'COMPLETED',
  );
  expect(model).toHaveBeenCalled();
  model.mockRestore();
  // Real sockets reject unauthorized joins and prevent even queued private payload delivery.
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing server');
  async function client(token: string) {
    const socket = connect(`http://127.0.0.1:${(address as { port: number }).port}`, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });
    clients.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });
    return socket;
  }
  const sa = await client(a.token),
    sb = await client(b.token),
    sc = await client(c2.token);
  const ack = (socket: Socket, event: string, payload: object) =>
    new Promise<{ success: boolean }>((resolve) => socket.emit(event, payload, resolve));
  expect((await ack(sa, 'conversation:join', { conversationId: conv })).success).toBe(false);
  expect((await ack(sb, 'conversation:join', { conversationId: conv })).success).toBe(true);
  const typing = new Promise<{ conversationId: string }>((resolve) =>
    sb.once('typing:started', resolve),
  );
  expect((await ack(sc, 'typing:start', { conversationId: conv })).success).toBe(true);
  expect((await typing).conversationId).toBe(conv);
  const messagesA: unknown[] = [],
    messagesB: unknown[] = [];
  sa.on('message:new', (m) => messagesA.push(m));
  sb.on('message:new', (m) => messagesB.push(m));
  await emitToUser(a.id, 'message:new', {
    id: sent.body.data.id,
    conversationId: conv,
    text: 'forbidden',
  });
  await emitToUser(b.id, 'message:new', {
    id: sent.body.data.id,
    conversationId: conv,
    text: 'private',
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(messagesA).toHaveLength(0);
  expect(messagesB).toHaveLength(1);
  expect(
    (
      await call(b.token, 'post', `/recruiters/jobs/${node}/assignment`, {
        recruiterId: b.id,
        reason: 'Unauthorized reassignment',
      })
    ).status,
  ).toBe(403);
  const change = await call(a.token, 'post', `/recruiters/jobs/${react}/assignment`, {
    recruiterId: a.id,
    reason: 'Recruiter coverage for development test',
  });
  expect(change.status).toBe(200);
  const job = await database.job.findUniqueOrThrow({ where: { id: react } });
  expect(job.createdById).toBe(b.id);
  expect(job.publishedById).toBe(b.id);
  expect(job.recruiterId).toBe(a.id);
  await emitToUser(a.id, 'message:new', {
    id: sent.body.data.id,
    conversationId: conv,
    text: 'stale queued history',
  });
  await emitToUser(b.id, 'message:new', {
    id: sent.body.data.id,
    conversationId: conv,
    text: 'revoked recipient',
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(messagesA).toHaveLength(0);
  expect(messagesB).toHaveLength(1);
  expect((await call(b.token, 'get', `/conversations/${conv}/messages`)).status).toBe(404);
  expect((await call(a.token, 'get', `/conversations/${conv}/messages`)).body.data).toHaveLength(0);
  expect((await call(a.token, 'get', `/message-attachments/${attachmentId}`)).status).toBe(404);
  await expect(assertApplicationTaskAccess(task)).rejects.toMatchObject({ status: 404 });
  expect((await call(b.token, 'get', `/ai/tasks/${task.id}`)).status).toBe(404);
  await call(c2.token, 'post', `/conversations/${conv}/messages`, {
    clientId: randomUUID(),
    text: 'New discussion with the replacement recruiter.',
  });
  const newHistory = await call(a.token, 'get', `/conversations/${conv}/messages`);
  expect(newHistory.body.data).toHaveLength(1);
  const dashboard = await call(a.token, 'get', `/recruiters/me/dashboard?companyId=${companyId}`);
  expect(JSON.stringify(dashboard.body)).not.toContain('Private React discussion before');
  const newSource = await conversationAiSource(await actorFor(a.token), conv);
  expect(newSource.source).not.toContain('Private React discussion before');
  expect(
    (
      await call(a.token, 'post', `/recruiters/conversations/${conv}/handover`, {
        reason: 'Continuity reviewed for local fixture',
        confirmHistoryTransfer: true,
      })
    ).status,
  ).toBe(200);
  expect((await call(a.token, 'get', `/conversations/${conv}/messages`)).body.data).toHaveLength(2);
  expect((await call(a.token, 'get', `/message-attachments/${attachmentId}`)).status).toBe(200);
  expect(
    await database.notification.count({ where: { userId: c2.id, type: 'conversation:handover' } }),
  ).toBe(1);
  // Suspension and removal are scoped to the company and enforced for old tokens and sockets.
  await database.companyMembership.update({
    where: { userId_companyId: { userId: a.id, companyId } },
    data: { active: false },
  });
  expect((await call(a.token, 'get', `/conversations/${conv}/messages`)).status).toBe(403);
  expect((await ack(sa, 'conversation:join', { conversationId: conv })).success).toBe(false);
  await database.companyMembership.update({
    where: { userId_companyId: { userId: a.id, companyId } },
    data: { active: true },
  });
  expect((await call(a.token, 'get', `/conversations/${conv}/messages`)).status).toBe(200);
  await database.companyMembership.update({
    where: { userId_companyId: { userId: a.id, companyId } },
    data: { active: false, removedAt: new Date() },
  });
  expect((await call(a.token, 'get', `/conversations/${conv}/messages`)).status).toBe(404);
  expect((await call(c2.token, 'get', `/conversations/${conv}/messages`)).status).toBe(200);
}, 60000);
