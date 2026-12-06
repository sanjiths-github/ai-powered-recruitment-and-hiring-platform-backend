// 1. This repeatable fixture only adds synthetic applicants to existing local vacancies.
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { database } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { textPdf } from '../fixtures/pdf.js';

const marker = '[DEVELOPMENT TEST DATA]';
const password = 'Candidate@123';
const app = createApp();
if (
  env.NODE_ENV === 'production' ||
  !['localhost', '127.0.0.1', '[::1]'].includes(new URL(env.DATABASE_URL).hostname)
)
  throw new Error('Only a local development database is supported.');

const baseFixtures = [
  {
    name: 'Meera Nair',
    email: 'meera.react.dev@example.test',
    title: 'React Developer',
    years: 3,
    skills: ['React', 'Next.js', 'TypeScript', 'Tailwind CSS', 'JavaScript', 'Git'],
    project: 'Fictional Accessible Dashboard',
    description:
      'Built a fictional responsive dashboard using React, Next.js, TypeScript and Tailwind CSS. Implemented keyboard navigation and API loading and error states.',
    answer:
      'In my fictional React dashboard, I used semantic buttons, labelled controls, keyboard focus management and live regions for asynchronous updates. I tested loading, error and empty states.',
  },
  {
    name: 'Rahul Menon',
    email: 'rahul.node.dev@example.test',
    title: 'Node.js Developer',
    years: 4,
    skills: [
      'Node.js',
      'Express.js',
      'PostgreSQL',
      'REST APIs',
      'TypeScript',
      'Docker',
      'Socket.IO',
      'Git',
    ],
    project: 'Fictional Recruitment API',
    description:
      'Built a fictional Node.js and Express.js REST API with PostgreSQL transactions, input validation, authorization, automated tests and Docker development tooling.',
    answer:
      'In my fictional recruitment API, I used Express.js validation and authorization, PostgreSQL transactions and parameterized queries, pagination, structured error handling and integration tests.',
  },
];

// An additive batch keeps the original two demonstration applicants untouched.
const fixtures = process.argv.includes('--additional')
  ? baseFixtures.map((fixture, index) => ({
      ...fixture,
      name: index === 0 ? 'Ananya Iyer' : 'Arjun Nair',
      email:
        index === 0 ? 'ananya.react.additional@example.test' : 'arjun.node.additional@example.test',
    }))
  : baseFixtures;

async function api(
  method: 'post' | 'patch',
  path: string,
  token: string | undefined,
  body: object,
) {
  let call = request(app)[method](`${env.API_PREFIX}${path}`);
  if (token) call = call.set('Authorization', `Bearer ${token}`);
  const response = await call.send(body);
  if (!response.body.success)
    throw new Error(`${path}: ${response.status} ${JSON.stringify(response.body.error)}`);
  return response.body.data;
}

async function main() {
  const company = await database.company.findFirstOrThrow({
    where: { name: { equals: 'connectrader', mode: 'insensitive' } },
  });
  const plan = await database.plan.findUniqueOrThrow({ where: { name: 'CANDIDATE_FREE' } });
  const results = [];
  for (const fixture of fixtures) {
    const job = await database.job.findFirstOrThrow({
      where: {
        companyId: company.id,
        title: fixture.title,
        status: 'PUBLISHED',
        deadline: { gt: new Date() },
      },
    });
    const questions = job.screeningQuestions as {
      id: string;
      type: string;
      text: string;
      required: boolean;
    }[];
    if (questions.some((q) => !['SHORT_TEXT', 'LONG_TEXT'].includes(q.type)))
      throw new Error('Review screening questions before adding this fixture.');

    // 2. Fixture accounts are explicitly fictional; existing non-fixture users are never changed.
    let user = await database.user.findUnique({
      where: { email: fixture.email },
      include: { candidate: true },
    });
    if (user && (user.role !== 'CANDIDATE' || !user.candidate?.summary.includes(marker)))
      throw new Error(`Refusing to modify a non-fixture account: ${fixture.email}`);
    if (!user)
      user = await database.user.create({
        data: {
          email: fixture.email,
          name: fixture.name,
          role: 'CANDIDATE',
          passwordHash: await bcrypt.hash(password, 12),
          emailVerifiedAt: new Date(),
          candidate: { create: { summary: `${marker} Fictional ${fixture.title} profile.` } },
          subscriptions: { create: { planId: plan.id } },
        },
        include: { candidate: true },
      });
    const login = await api('post', '/auth/login', undefined, { email: fixture.email, password });
    const token = login.accessToken as string;
    const existing = await database.application.findUnique({
      where: { candidateId_jobId: { candidateId: user.id, jobId: job.id } },
    });
    if (!existing) {
      // 3. Use normal authenticated profile, resume and application APIs for all hiring records.
      await api('patch', '/candidates/me', token, {
        headline: fixture.title,
        summary: `${marker} Fictional candidate with ${fixture.years} years of reported experience. ${fixture.description}`,
        experienceYears: fixture.years,
        country: 'IN',
        city: 'Kochi',
        timezone: 'Asia/Kolkata',
        visibility: 'VERIFIED_RECRUITERS',
        openToWork: true,
        availability: 'WITHIN_TWO_WEEKS',
        invitationsEnabled: true,
        invitationEmailEnabled: false,
        salaryVisible: false,
        workModes: ['REMOTE'],
        employmentTypes: ['FULL_TIME'],
        authorizedCountries: ['IN'],
        skills: fixture.skills,
        history: [
          {
            company: 'Fictional Development Studio',
            title: fixture.title,
            startDate: `${2026 - fixture.years}-01`,
            endDate: null,
          },
        ],
        education: [
          {
            qualification: 'B.Tech in Computer Science',
            institution: 'Fictional Technology Institute',
          },
        ],
        projects: [{ name: fixture.project, description: fixture.description }],
      });
      const filename = `${fixture.name.replaceAll(' ', '-')}-DEV-TEST.pdf`;
      let resume = await database.resume.findFirst({ where: { userId: user.id, name: filename } });
      if (!resume) {
        const upload = await request(app)
          .post(`${env.API_PREFIX}/resumes`)
          .set('Authorization', `Bearer ${token}`)
          .attach(
            'file',
            textPdf([
              fixture.name,
              fixture.title,
              marker,
              `Reported experience: ${fixture.years} years`,
              `Skills: ${fixture.skills.join(', ')}`,
              fixture.project,
              fixture.description,
            ]),
            { filename, contentType: 'application/pdf' },
          );
        if (!upload.body.success)
          throw new Error(`Resume upload failed: ${JSON.stringify(upload.body.error)}`);
        resume = upload.body.data;
      }
      if (!resume) throw new Error('Resume missing.');
      await api('post', '/applications', token, {
        jobId: job.id,
        resumeId: resume.id,
        consent: true,
        coverLetter: `${marker} I am applying for the ${fixture.title} development vacancy. My fictional professional profile reports ${fixture.years} years of experience. ${fixture.description} This application is synthetic local test data.`,
        answers: questions.map((q) => ({ questionId: q.id, answer: fixture.answer })),
      });
    }
    // 4. Verify durable application snapshots, resume linkage, history and conversation creation.
    const saved = await database.application.findUniqueOrThrow({
      where: { candidateId_jobId: { candidateId: user.id, jobId: job.id } },
      include: { conversation: true, history: true },
    });
    if (
      !saved.resumeId ||
      !saved.professionalSnapshot ||
      !saved.conversation ||
      !saved.history.length
    )
      throw new Error('Application workflow verification failed.');
    results.push({
      name: fixture.name,
      email: fixture.email,
      job: job.title,
      applicationId: saved.id,
      status: saved.status,
      matchScore: saved.relevanceScore,
      result: existing ? 'already present' : 'created',
    });
  }
  console.log(JSON.stringify({ company: company.name, applicants: results }, null, 2));
}

try {
  await main();
} finally {
  await database.$disconnect();
}
