import { beforeAll, afterAll, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/app.js';
import { database } from '../../src/config/database.js';
import { registerAccount, mailToken } from '../helpers.js';
const app = createApp();
let owner: Awaited<ReturnType<typeof registerAccount>>,
  viewer: typeof owner,
  outsider: typeof owner;
let id: string, slug: string, viewerMembership: string;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
beforeAll(async () => {
  owner = await registerAccount(app, 'RECRUITER');
  viewer = await registerAccount(app, 'RECRUITER');
  outsider = await registerAccount(app, 'RECRUITER');
  const r = await request(app)
    .post('/api/v1/companies')
    .set(auth(owner.token))
    .send({
      name: 'Fictional company workspace',
      website: `https://${randomUUID()}.example.test`,
      industry: 'Technology',
      description: 'This company exists only to test company workspace behavior.',
      country: 'IN',
      details: { size: '11–50' },
    });
  expect(r.status).toBe(201);
  id = r.body.data.id;
  slug = r.body.data.slug;
  const membership = await database.companyMembership.create({
    data: { companyId: id, userId: viewer.id, role: 'VIEWER' },
  });
  viewerMembership = membership.id;
  await database.company.update({ where: { id }, data: { verification: 'VERIFIED' } });
}, 30000);
afterAll(() => database.$disconnect());
it('calculates completion and metrics from saved records, with bounded editable contracts', async () => {
  const r = await request(app).get(`/api/v1/companies/${id}/dashboard`).set(auth(owner.token));
  expect(r.status).toBe(200);
  expect(r.body.data.completion.percentage).toBe(60);
  expect(r.body.data.statistics).toMatchObject({
    totalJobs: 0,
    uniqueApplicants: 0,
    uniqueMatches: 0,
    activeMembers: 2,
  });
  const catalogue = await request(app)
    .get(`/api/v1/companies/${id}/catalogue`)
    .set(auth(owner.token));
  expect(catalogue.status).toBe(200);
  expect(
    catalogue.body.data.editor.properties.details.properties.locations.items.properties.country,
  ).toMatchObject({ type: 'string' });
  expect(catalogue.body.data.benefits.length).toBeGreaterThan(10);
});
it('enforces membership and role boundaries on reads, edits and owner actions', async () => {
  expect(
    (await request(app).get(`/api/v1/companies/${id}/profile`).set(auth(outsider.token))).status,
  ).toBe(404);
  expect(
    (
      await request(app)
        .patch(`/api/v1/companies/${id}`)
        .set(auth(viewer.token))
        .send({ industry: 'Design' })
    ).status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .post(`/api/v1/companies/${id}/invitations`)
        .set(auth(viewer.token))
        .send({ email: 'person@example.test', role: 'RECRUITER' })
    ).status,
  ).toBe(403);
  const membership = await database.companyMembership.findFirstOrThrow({
    where: { companyId: id, role: 'OWNER' },
  });
  expect(
    (
      await request(app)
        .delete(`/api/v1/companies/${id}/memberships/${membership.id}`)
        .set(auth(owner.token))
    ).status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .patch(`/api/v1/companies/${id}/memberships/${viewerMembership}`)
        .set(auth(owner.token))
        .send({ role: 'OWNER' })
    ).status,
  ).toBe(422);
});
it('keeps nonidentity edits verified and uses an explicit public allowlist', async () => {
  const edit = await request(app)
    .patch(`/api/v1/companies/${id}`)
    .set(auth(owner.token))
    .send({
      description: 'Updated truthful company description for our fictional QA company.',
      details: {
        phone: 'private phone',
        contacts: {
          recruitmentEmail: 'private@example.test',
          publicEmail: false,
          publicPhone: false,
          socialLinks: [],
        },
        visibility: 'PUBLIC',
      },
    });
  expect(edit.status).toBe(200);
  expect(edit.body.data.verification).toBe('VERIFIED');
  const preview = await request(app).get(`/api/v1/companies/${id}/preview`).set(auth(owner.token));
  const publicRead = await request(app).get(`/api/v1/companies/${slug}`);
  expect(publicRead.status).toBe(200);
  expect(publicRead.body.data).toEqual(preview.body.data);
  expect(publicRead.body.data).not.toHaveProperty('details');
  expect(publicRead.body.data).not.toHaveProperty('memberships');
  expect(publicRead.body.data.publicPhone).toBeNull();
  expect(JSON.stringify(publicRead.body.data)).not.toContain('private@example.test');
  await request(app)
    .patch(`/api/v1/companies/${id}`)
    .set(auth(owner.token))
    .send({ details: { visibility: 'PRIVATE' } });
  expect((await request(app).get(`/api/v1/companies/${slug}`)).status).toBe(404);
  const search = await request(app).get(
    '/api/v1/companies/search?q=Fictional%20company%20workspace',
  );
  expect(search.body.data).toEqual([]);
});
it('rechecks invitations, capacity, cancellation, resend rotation and single use', async () => {
  const invite = (email: string) =>
    request(app)
      .post(`/api/v1/companies/${id}/invitations`)
      .set(auth(owner.token))
      .send({ email, role: 'RECRUITER', message: 'Join the fictional QA team.' });
  expect((await invite(viewer.email)).status).toBe(409);
  let r = await invite(outsider.email);
  expect(r.status).toBe(201);
  const invitationId = r.body.data.id;
  const original = await mailToken(outsider.email, 'COMPANY_INVITATION');
  expect((await invite(outsider.email)).status).toBe(409);
  expect(
    (
      await request(app)
        .post(`/api/v1/companies/${id}/invitations/${invitationId}/resend`)
        .set(auth(owner.token))
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .post('/api/v1/company-invitations/accept')
        .set(auth(outsider.token))
        .send({ token: original })
    ).status,
  ).toBe(404);
  const rotated = await mailToken(outsider.email, 'COMPANY_INVITATION');
  expect(rotated).not.toBe(original);
  expect(
    (
      await request(app)
        .post(`/api/v1/companies/${id}/invitations/${invitationId}/cancel`)
        .set(auth(owner.token))
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .post('/api/v1/company-invitations/accept')
        .set(auth(outsider.token))
        .send({ token: rotated })
    ).status,
  ).toBe(409);
  r = await invite(outsider.email);
  expect(r.status).toBe(201);
  const token = await mailToken(outsider.email, 'COMPANY_INVITATION');
  expect(
    (
      await request(app)
        .post('/api/v1/company-invitations/accept')
        .set(auth(outsider.token))
        .send({ token })
    ).status,
  ).toBe(200);
  expect(
    (
      await request(app)
        .post('/api/v1/company-invitations/accept')
        .set(auth(outsider.token))
        .send({ token })
    ).status,
  ).toBe(409);
  const sub = await database.subscription.findFirstOrThrow({ where: { companyId: id } });
  await database.plan.update({ where: { id: sub.planId }, data: { teamLimit: 3 } });
  expect((await invite('capacity@example.test')).status).toBe(409);
  await database.plan.update({ where: { id: sub.planId }, data: { teamLimit: 10 } });
});
it('isolates verification documents from other companies, viewers and public DTOs', async () => {
  const bytes = Buffer.from('%PDF-1.4\nFictional verification QA fixture');
  const uploaded = await request(app)
    .post(`/api/v1/companies/${id}/verification/documents`)
    .set(auth(owner.token))
    .attach('file', bytes, { filename: 'fixture.pdf', contentType: 'application/pdf' });
  expect(uploaded.status).toBe(201);
  const doc = uploaded.body.data.id;
  const url = `/api/v1/companies/${id}/verification/documents/${doc}`;
  expect((await request(app).get(url).set(auth(viewer.token))).status).toBe(403);
  expect((await request(app).get(url).set(auth(outsider.token))).status).toBe(403);
  expect((await request(app).get(url).set(auth(owner.token))).status).toBe(200);
  const preview = await request(app).get(`/api/v1/companies/${id}/preview`).set(auth(owner.token));
  expect(JSON.stringify(preview.body.data)).not.toContain('fixture.pdf');
  expect(JSON.stringify(preview.body.data)).not.toContain('storageKey');
  const invalid = await request(app)
    .post(`/api/v1/companies/${id}/verification/documents`)
    .set(auth(owner.token))
    .attach('file', Buffer.from('not an image'), { filename: 'bad.png', contentType: 'image/png' });
  expect(invalid.status).toBe(422);
});
it('saves culture and benefits, validates technologies and locations, and updates branding completion', async () => {
  const culture = Object.fromEntries(
    [
      'description',
      'teamEnvironment',
      'leadershipStyle',
      'communication',
      'diversity',
      'learning',
      'workLifeBalance',
      'recognition',
      'socialActivities',
      'community',
    ].map((key) => [key, key === 'description' ? 'A collaborative fictional team.' : '']),
  );
  const patch = (details: unknown) =>
    request(app).patch(`/api/v1/companies/${id}`).set(auth(owner.token)).send({ details });
  expect(
    (
      await patch({
        culture,
        benefits: { ids: ['health'], description: 'Health coverage.', noAdditionalBenefits: false },
      })
    ).status,
  ).toBe(200);
  expect((await patch({ technologyIds: [randomUUID()] })).status).toBe(422);
  const location = {
    id: randomUUID(),
    name: 'Remote office',
    type: 'REMOTE',
    country: 'IN',
    region: '',
    city: '',
    address: '',
    postalCode: '',
    timezone: 'Asia/Kolkata',
    headquarters: true,
    public: true,
  };
  expect((await patch({ locations: [location, { ...location, id: randomUUID() }] })).status).toBe(
    422,
  );
  expect((await patch({ locations: [location] })).status).toBe(200);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=',
    'base64',
  );
  for (const kind of ['logo', 'cover'])
    expect(
      (
        await request(app)
          .post(`/api/v1/companies/${id}/${kind}`)
          .set(auth(owner.token))
          .attach('file', png, { filename: 'fixture.png', contentType: 'image/png' })
      ).status,
    ).toBe(201);
  let completion = await request(app)
    .get(`/api/v1/companies/${id}/completion`)
    .set(auth(owner.token));
  expect(completion.body.data.percentage).toBe(100);
  expect(
    (await request(app).delete(`/api/v1/companies/${id}/logo`).set(auth(viewer.token))).status,
  ).toBe(403);
  expect(
    (await request(app).delete(`/api/v1/companies/${id}/logo`).set(auth(owner.token))).status,
  ).toBe(200);
  completion = await request(app).get(`/api/v1/companies/${id}/completion`).set(auth(owner.token));
  expect(completion.body.data.percentage).toBe(80);
  expect(
    (await patch({ benefits: { ids: ['health'], description: '', noAdditionalBenefits: true } }))
      .status,
  ).toBe(422);
});
it('removes memberships and revokes reads, then reverifies actual identity changes', async () => {
  expect(
    (
      await request(app)
        .delete(`/api/v1/companies/${id}/memberships/${viewerMembership}`)
        .set(auth(owner.token))
    ).status,
  ).toBe(200);
  expect(
    (await request(app).get(`/api/v1/companies/${id}/profile`).set(auth(viewer.token))).status,
  ).toBe(404);
  const edit = await request(app)
    .patch(`/api/v1/companies/${id}`)
    .set(auth(owner.token))
    .send({ name: 'Changed company identity' });
  expect(edit.status).toBe(200);
  expect(edit.body.data.verification).toBe('PENDING');
  expect(await database.companyVerification.count({ where: { companyId: id } })).toBe(1);
});
