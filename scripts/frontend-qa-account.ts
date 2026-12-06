// 1. Optional, explicitly fictional local QA account; never edits a user's existing account.
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { database } from '../src/config/database.js';

if (!['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname))
  throw new Error('QA accounts are restricted to the local development database.');
const email = 'frontend-qa@example.test';
const password = process.env.SEED_QA_PASSWORD ?? process.env.SEED_DEMO_PASSWORD;
if (!password || password.length < 12)
  throw new Error('Configure a strong local SEED_QA_PASSWORD or SEED_DEMO_PASSWORD.');
try {
  const template = await database.user.findUnique({
    where: { email: 'recruiter1@example.test' },
    include: { memberships: true },
  });
  if (!template?.memberships[0]) throw new Error('Seed the fictional demo company first.');
  const passwordHash = await bcrypt.hash(password, 12);
  const account = await database.user.upsert({
    where: { email },
    update: {},
    create: {
      email,
      name: 'Fictional QA Recruiter',
      role: 'RECRUITER',
      emailVerifiedAt: new Date(),
      passwordHash,
      recruiter: {
        create: {
          designation: 'QA Hiring Manager',
          phone: '+1-202-555-0100',
          approved: true,
          details: { timezone: 'Asia/Kolkata' },
        },
      },
      memberships: { create: { companyId: template.memberships[0].companyId, role: 'VIEWER' } },
    },
  });
  // Rotate only the explicitly named fixture, never a user's differently named account.
  if (account.name === 'Fictional QA Recruiter') {
    await database.user.update({ where: { id: account.id }, data: { passwordHash } });
    await database.session.updateMany({
      where: { userId: account.id },
      data: { revokedAt: new Date() },
    });
  }
  console.log(`Created or preserved fictional read-only QA account ${account.email}.`);
} finally {
  await database.$disconnect();
}
