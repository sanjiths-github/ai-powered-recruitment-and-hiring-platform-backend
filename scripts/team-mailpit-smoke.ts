// 1. Explicit local-only walkthrough against real SMTP, HTTP handlers and persisted memberships.
import 'dotenv/config';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app.js';
import { database } from '../src/config/database.js';
import { env } from '../src/config/env.js';
if (
  env.NODE_ENV !== 'development' ||
  !['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname) ||
  env.EMAIL_PROVIDER !== 'smtp'
)
  throw new Error('Run only in local development with Mailpit SMTP configured.');
const app = createApp();
const email = `team-mailpit-${randomUUID()}@example.test`;
const password = process.env.SEED_DEMO_PASSWORD!;
function check(response: request.Response, status = 200) {
  if (response.status !== status)
    throw new Error(`HTTP ${response.status}: ${response.body.error?.message}`);
  return response.body.data;
}
try {
  const owner = check(
    await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'recruiter1@example.test', password }),
  );
  const membership = await database.companyMembership.findFirstOrThrow({
    where: { userId: owner.user.id, role: 'OWNER', active: true },
  });
  const companyId = membership.companyId;
  const invitation = check(
    await request(app)
      .post(`/api/v1/companies/${companyId}/invitations`)
      .auth(owner.accessToken, { type: 'bearer' })
      .send({
        email,
        role: 'RECRUITER',
        message: 'Synthetic development Mailpit acceptance walkthrough.',
      }),
    201,
  );
  const inbox = (await fetch('http://127.0.0.1:8025/api/v1/messages').then((r) => r.json())) as {
    messages: { ID: string; To: { Address: string }[] }[];
  };
  const message = inbox.messages.find((mail) => mail.To.some((to) => to.Address === email));
  if (!message) throw new Error('Invitation did not arrive in Mailpit.');
  const mail = (await fetch(`http://127.0.0.1:8025/api/v1/message/${message.ID}`).then((r) =>
    r.json(),
  )) as { Text: string };
  const token = decodeURIComponent(mail.Text.match(/#token=([^\s]+)/)?.[1] ?? '');
  if (!token) throw new Error('Mailpit invitation has no acceptance link.');
  check(await request(app).post('/api/v1/company-invitations/inspect').send({ token }));
  check(
    await request(app)
      .post('/api/v1/company-invitations/register')
      .send({ token, name: 'Fictional Mailpit Team Member', password, confirmPassword: password }),
    201,
  );
  const member = check(await request(app).post('/api/v1/auth/login').send({ email, password }));
  check(
    await request(app)
      .get(`/api/v1/companies/${companyId}/dashboard`)
      .auth(member.accessToken, { type: 'bearer' }),
  );
  const joined = await database.companyMembership.findUniqueOrThrow({
    where: { userId_companyId: { userId: member.user.id, companyId } },
  });
  const path = `/api/v1/companies/${companyId}/memberships/${joined.id}`;
  check(
    await request(app)
      .patch(path)
      .auth(owner.accessToken, { type: 'bearer' })
      .send({ active: false }),
  );
  check(
    await request(app)
      .get(`/api/v1/companies/${companyId}/dashboard`)
      .auth(member.accessToken, { type: 'bearer' }),
    403,
  );
  check(
    await request(app)
      .patch(path)
      .auth(owner.accessToken, { type: 'bearer' })
      .send({ active: true }),
  );
  check(
    await request(app)
      .get(`/api/v1/companies/${companyId}/dashboard`)
      .auth(member.accessToken, { type: 'bearer' }),
  );
  check(await request(app).delete(path).auth(owner.accessToken, { type: 'bearer' }));
  check(
    await request(app)
      .get(`/api/v1/companies/${companyId}/dashboard`)
      .auth(member.accessToken, { type: 'bearer' }),
    404,
  );
  const saved = await database.companyInvitation.findUniqueOrThrow({
    where: { id: invitation.id },
  });
  console.log(
    JSON.stringify(
      {
        mailpitDelivered: true,
        emailStatus: saved.emailStatus,
        companyId,
        invitationId: saved.id,
        memberId: member.user.id,
        membershipId: joined.id,
        finalStatus: 'REMOVED',
        workflow: 'accept/register/login/dashboard/suspend/reactivate/remove passed',
      },
      null,
      2,
    ),
  );
} finally {
  await database.$disconnect();
}
