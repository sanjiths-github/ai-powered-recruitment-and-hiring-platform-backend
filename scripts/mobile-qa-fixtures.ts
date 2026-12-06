// Explicitly fictional local QA workspace. Existing users and companies are never modified.
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { database } from '../src/config/database.js';
import { env } from '../src/config/env.js';
if (
  env.NODE_ENV === 'production' ||
  !['localhost', '127.0.0.1'].includes(new URL(env.DATABASE_URL).hostname)
)
  throw new Error('Local development database required.');
const credentialsPath = '../frontend/.mobile-tools/qa.json';
try {
  let previous: { password?: string } = {};
  try {
    previous = JSON.parse(await readFile(credentialsPath, 'utf8'));
  } catch {
    /* First local QA setup. */
  }
  const password = previous.password ?? `Mobile-QA-${randomBytes(18).toString('hex')}!`;
  const passwordHash = await bcrypt.hash(password, 12);
  const owner = await database.user.upsert({
    where: { email: 'android-recruiter@example.test' },
    update: {},
    create: {
      email: 'android-recruiter@example.test',
      name: 'Mobile QA Recruiter',
      role: 'RECRUITER',
      passwordHash,
      emailVerifiedAt: new Date(),
      recruiter: {
        create: {
          approved: true,
          designation: 'Fictional QA Recruiter',
          phone: '+1-202-555-0100',
          biography: '[MOBILE QA] Fictional testing profile.',
        },
      },
    },
  });
  if (owner.name !== 'Mobile QA Recruiter')
    throw new Error('Refusing to use a non-fixture account.');
  const recruiterPlan = await database.plan.findUniqueOrThrow({ where: { name: 'RECRUITER_PRO' } });
  const candidatePlan = await database.plan.findUniqueOrThrow({ where: { name: 'CANDIDATE_PRO' } });
  const company = await database.company.upsert({
    where: { slug: 'mobile-qa-workspace' },
    update: {},
    create: {
      slug: 'mobile-qa-workspace',
      domain: 'mobile-qa.example.test',
      name: '[MOBILE QA] Fictional Recruitment',
      website: 'https://mobile-qa.example.test',
      industry: 'Software',
      description: 'Fictional workspace for Android integration checks.',
      country: 'IN',
      verification: 'VERIFIED',
      memberships: { create: { userId: owner.id, role: 'OWNER' } },
      subscriptions: { create: { planId: recruiterPlan.id } },
    },
  });
  const candidate = await database.user.upsert({
    where: { email: 'android-candidate@example.test' },
    update: {},
    create: {
      email: 'android-candidate@example.test',
      name: 'Mobile QA Candidate',
      role: 'CANDIDATE',
      passwordHash,
      emailVerifiedAt: new Date(),
      candidate: {
        create: {
          headline: 'Fictional React and Node Developer',
          summary: '[MOBILE QA] Fictional profile for Android testing.',
          experienceYears: 3,
          country: 'IN',
          openToWork: true,
          visibility: 'VERIFIED_RECRUITERS',
        },
      },
      subscriptions: { create: { planId: candidatePlan.id } },
    },
  });
  if (candidate.name !== 'Mobile QA Candidate')
    throw new Error('Refusing to use a non-fixture account.');
  const category = await database.category.findFirstOrThrow();
  const job = await database.job.upsert({
    where: { slug: 'mobile-qa-react-node-developer' },
    update: {},
    create: {
      slug: 'mobile-qa-react-node-developer',
      companyId: company.id,
      recruiterId: owner.id,
      createdById: owner.id,
      publishedById: owner.id,
      title: '[MOBILE QA] React and Node.js Developer',
      description:
        'Fictional React and Node.js vacancy used to validate real local Android workflows.',
      status: 'PUBLISHED',
      categoryId: category.id,
      deadline: new Date(Date.now() + 30 * 86400000),
      resumeRequired: false,
      publishedAt: new Date(),
    },
  });
  await mkdir('../frontend/.mobile-tools', { recursive: true });
  await writeFile(
    credentialsPath,
    JSON.stringify(
      {
        password,
        recruiter: owner.email,
        recruiterId: owner.id,
        candidate: candidate.email,
        candidateId: candidate.id,
        companyId: company.id,
        jobId: job.id,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(
    'Fictional mobile QA recruiter, candidate, company and job ready. Credentials saved only in gitignored .mobile-tools/qa.json.',
  );
} finally {
  await database.$disconnect();
}
