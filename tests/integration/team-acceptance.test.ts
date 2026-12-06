import { afterAll, expect, it } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import { io as connect } from 'socket.io-client';
import { initializeSockets, emitToUser } from '../../src/sockets/socket-server.js';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/app.js';
import { database } from '../../src/config/database.js';
import { registerAccount, mailToken, testPassword } from '../helpers.js';
const app = createApp();
afterAll(() => database.$disconnect());

it('accepts an email-bound invitation, signs in, and enforces company-scoped suspension, reactivation and removal', async () => {
  const owner = await registerAccount(app, 'RECRUITER');
  const company = await request(app)
    .post('/api/v1/companies')
    .auth(owner.token, { type: 'bearer' })
    .send({
      name: 'Fictional invitation QA',
      website: `https://${randomUUID()}.example.test`,
      industry: 'Technology',
      description: 'Synthetic company for invitation acceptance testing.',
      country: 'IN',
    });
  expect(company.status).toBe(201);
  const id = company.body.data.id as string;
  const email = `invite-${randomUUID()}@example.test`;
  const invitation = await request(app)
    .post(`/api/v1/companies/${id}/invitations`)
    .auth(owner.token, { type: 'bearer' })
    .send({ email, role: 'RECRUITER' });
  expect(invitation.status, invitation.text).toBe(201);
  const token = await mailToken(email, 'COMPANY_INVITATION');
  const inspect = await request(app).post('/api/v1/company-invitations/inspect').send({ token });
  expect(inspect.body.data).toMatchObject({
    email,
    companyId: id,
    existingAccount: false,
    role: 'RECRUITER',
  });
  expect(
    (
      await request(app)
        .post('/api/v1/company-invitations/register')
        .send({
          token,
          name: 'Fictional Member',
          password: testPassword,
          confirmPassword: 'Different-Password!',
        })
    ).status,
  ).toBe(422);
  const accepted = await request(app)
    .post('/api/v1/company-invitations/register')
    .send({
      token,
      name: 'Fictional Member',
      password: testPassword,
      confirmPassword: testPassword,
    });
  expect(accepted.status, accepted.text).toBe(201);
  expect(
    (
      await request(app)
        .post('/api/v1/company-invitations/register')
        .send({ token, name: 'Duplicate', password: testPassword, confirmPassword: testPassword })
    ).status,
  ).toBe(409);
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: testPassword });
  expect(login.status).toBe(200);
  const memberToken = login.body.data.accessToken as string;
  const userId = login.body.data.user.id as string;
  const membership = await database.companyMembership.findUniqueOrThrow({
    where: { userId_companyId: { userId, companyId: id } },
  });
  expect(
    (
      await request(app)
        .get(`/api/v1/companies/${id}/dashboard`)
        .auth(memberToken, { type: 'bearer' })
    ).status,
  ).toBe(200);
  const other = await database.company.create({
    data: {
      name: 'Other synthetic company',
      slug: randomUUID(),
      domain: `${randomUUID()}.example.test`,
      website: 'https://example.test',
      industry: 'Technology',
      description: 'Synthetic second workspace',
      country: 'IN',
      memberships: { create: { userId, role: 'VIEWER' } },
    },
  });
  const path = `/api/v1/companies/${id}/memberships/${membership.id}`;
  expect(
    (await request(app).patch(path).auth(owner.token, { type: 'bearer' }).send({ active: false }))
      .status,
  ).toBe(200);
  const denied = await request(app)
    .get(`/api/v1/companies/${id}/dashboard`)
    .auth(memberToken, { type: 'bearer' });
  expect(denied.status).toBe(403);
  expect(denied.body.error.code).toBe('MEMBERSHIP_SUSPENDED');
  expect(
    (
      await request(app)
        .get(`/api/v1/companies/${other.id}/dashboard`)
        .auth(memberToken, { type: 'bearer' })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .patch(path)
        .auth(owner.token, { type: 'bearer' })
        .send({ active: true, role: 'VIEWER' })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .get(`/api/v1/companies/${id}/dashboard`)
        .auth(memberToken, { type: 'bearer' })
    ).status,
  ).toBe(200);
  expect((await request(app).delete(path).auth(owner.token, { type: 'bearer' })).status).toBe(200);
  expect(
    (
      await request(app)
        .get(`/api/v1/companies/${id}/dashboard`)
        .auth(memberToken, { type: 'bearer' })
    ).status,
  ).toBe(404);
  expect(await database.user.findUnique({ where: { id: userId } })).not.toBeNull();
  const ownerMembership = await database.companyMembership.findUniqueOrThrow({
    where: { userId_companyId: { userId: owner.id, companyId: id } },
  });
  expect(
    (
      await request(app)
        .delete(`/api/v1/companies/${id}/memberships/${ownerMembership.id}`)
        .auth(owner.token, { type: 'bearer' })
    ).status,
  ).toBe(403);
  const delivery = await database.companyInvitation.findUniqueOrThrow({
    where: { id: invitation.body.data.id },
  });
  expect(delivery.emailStatus).toBe('MOCK_SAVED');
  expect(delivery.emailSentAt).not.toBeNull();
});

it('invalidates resend tokens and handles cancelled, expired and existing-account invitations', async () => {
  const owner = await registerAccount(app, 'RECRUITER');
  const member = await registerAccount(app, 'RECRUITER');
  const company = await request(app)
    .post('/api/v1/companies')
    .auth(owner.token, { type: 'bearer' })
    .send({
      name: 'Fictional token QA',
      website: `https://${randomUUID()}.example.test`,
      industry: 'Technology',
      description: 'Synthetic company for token lifecycle testing.',
      country: 'IN',
    });
  const id = company.body.data.id;
  const plan = await database.plan.create({
    data: {
      name: `QA-${randomUUID()}`,
      teamLimit: 10,
      jobLimit: 10,
      aiMonthlyLimit: 20,
      invitationMonthlyLimit: 20,
    },
  });
  await database.subscription.updateMany({ where: { companyId: id }, data: { planId: plan.id } });
  const invite = await request(app)
    .post(`/api/v1/companies/${id}/invitations`)
    .auth(owner.token, { type: 'bearer' })
    .send({ email: member.email, role: 'VIEWER' });
  const old = await mailToken(member.email, 'COMPANY_INVITATION');
  const base = `/api/v1/companies/${id}/invitations/${invite.body.data.id}`;
  expect(
    (await request(app).post(`${base}/resend`).auth(owner.token, { type: 'bearer' })).status,
  ).toBe(200);
  expect(
    (await request(app).post('/api/v1/company-invitations/inspect').send({ token: old })).status,
  ).toBe(404);
  const token = await mailToken(member.email, 'COMPANY_INVITATION');
  expect(
    (await request(app).post('/api/v1/company-invitations/inspect').send({ token })).body.data
      .existingAccount,
  ).toBe(true);
  expect(
    (
      await request(app)
        .post('/api/v1/company-invitations/accept')
        .auth(owner.token, { type: 'bearer' })
        .send({ token })
    ).status,
  ).toBe(400);
  expect(
    (
      await request(app)
        .post('/api/v1/company-invitations/accept')
        .auth(member.token, { type: 'bearer' })
        .send({ token })
    ).status,
  ).toBe(200);
  const cancelled = await request(app)
    .post(`/api/v1/companies/${id}/invitations`)
    .auth(owner.token, { type: 'bearer' })
    .send({ email: `cancel-${randomUUID()}@example.test`, role: 'RECRUITER' });
  const cancelledToken = await mailToken(cancelled.body.data.email, 'COMPANY_INVITATION');
  await request(app)
    .post(`/api/v1/companies/${id}/invitations/${cancelled.body.data.id}/cancel`)
    .auth(owner.token, { type: 'bearer' });
  expect(
    (await request(app).post('/api/v1/company-invitations/inspect').send({ token: cancelledToken }))
      .body.error.code,
  ).toBe('INVITATION_CANCELLED');
  const expired = await request(app)
    .post(`/api/v1/companies/${id}/invitations`)
    .auth(owner.token, { type: 'bearer' })
    .send({ email: `expired-${randomUUID()}@example.test`, role: 'RECRUITER' });
  const expiredToken = await mailToken(expired.body.data.email, 'COMPANY_INVITATION');
  await database.companyInvitation.update({
    where: { id: expired.body.data.id },
    data: { expiresAt: new Date(0) },
  });
  expect(
    (await request(app).post('/api/v1/company-invitations/inspect').send({ token: expiredToken }))
      .body.error.code,
  ).toBe('INVITATION_EXPIRED');
});

it('rechecks company access before delivering events to an already-connected socket', async () => {
  const member = await registerAccount(app, 'RECRUITER');
  const company = await database.company.create({
    data: {
      name: 'Socket QA',
      slug: randomUUID(),
      domain: `${randomUUID()}.example.test`,
      website: 'https://example.test',
      industry: 'Technology',
      description: 'Synthetic socket test',
      country: 'IN',
      memberships: { create: { userId: member.id, role: 'RECRUITER' } },
    },
  });
  const server = http.createServer(app);
  const io = initializeSockets(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const socket = connect(`http://127.0.0.1:${address.port}`, {
    auth: { token: member.token },
    transports: ['websocket'],
    reconnection: false,
  });
  const received: unknown[] = [];
  socket.on('company:profile-updated', (value) => received.push(value));
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    await emitToUser(member.id, 'company:profile-updated', { companyId: company.id });
    await delay(50);
    expect(received).toHaveLength(1);
    await database.companyMembership.update({
      where: { userId_companyId: { userId: member.id, companyId: company.id } },
      data: { active: false },
    });
    await emitToUser(member.id, 'company:profile-updated', { companyId: company.id });
    await delay(50);
    expect(received).toHaveLength(1);
    expect(socket.connected).toBe(true);
  } finally {
    socket.disconnect();
    await new Promise<void>((resolve) => io.close(() => resolve()));
  }
});
