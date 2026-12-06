// Development-only, repeatable API fixture for the Connectrader hiring walkthrough.
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { database } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { hash } from '../src/utils/crypto.js';
import { normalizeSkill } from '../src/modules/skills/skills.service.js';
import { slugify } from '../src/utils/http.js';
import { textPdf } from '../fixtures/pdf.js';
import { processOneMatchingTask } from '../src/workers/job-matching.worker.js';
import { processOneAiTask } from '../src/workers/ai.worker.js';
import { setTimeout as delay } from 'node:timers/promises';

const MARKER = '[DEVELOPMENT TEST DATA]';
const PASSWORD = 'Candidate@123';
const targetHost = new URL(process.env.DATABASE_URL ?? '').hostname;
if (env.NODE_ENV === 'production' || !['localhost', '127.0.0.1'].includes(targetHost))
  throw new Error('This fixture is restricted to a local development PostgreSQL database.');
const app = createApp();
type Payload = Record<string, unknown>;

async function api(method: 'get' | 'post' | 'patch', url: string, token?: string, body?: Payload) {
  let call = request(app)[method](`${env.API_PREFIX}${url}`);
  if (token) call = call.set('Authorization', `Bearer ${token}`);
  if (body) call = call.send(body);
  const result = await call;
  if (!result.body.success)
    throw new Error(`${method.toUpperCase()} ${url}: ${result.status} ${result.body.error?.code ?? ''} ${result.body.error?.message ?? ''}`);
  return result.body.data;
}

async function temporaryRecruiterToken(userId: string) {
  // A bounded local session exercises the normal API authorization policy without changing the owner's password.
  const session = await database.session.create({
    data: {
      userId,
      refreshHash: hash(randomUUID()),
      csrfHash: hash(randomUUID()),
      expiresAt: new Date(Date.now() + 30 * 60_000),
    },
  });
  const token = jwt.sign({ sid: session.id }, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    subject: userId,
    issuer: 'remote-saas',
    audience: 'remote-saas-api',
    expiresIn: 1800,
  });
  return { token, sessionId: session.id };
}

const fixtures = [
  {
    email: 'arun.node@example.com', name: 'Arun Kumar', headline: 'Backend Developer',
    experienceYears: 3, availability: 'WITHIN_TWO_WEEKS', salaryMin: 40_000,
    salaryMax: 60_000, category: 'Backend Development', title: 'Node.js Developer',
    jobMinimum: 2, jobMaximum: 4, jobSalaryMin: 35_000, jobSalaryMax: 60_000,
    skills: ['Node.js', 'Express.js', 'PostgreSQL', 'TypeScript', 'REST APIs', 'Socket.IO', 'Docker', 'Git'],
    required: ['Node.js', 'Express.js', 'PostgreSQL', 'REST APIs'],
    preferred: ['TypeScript', 'Docker', 'Socket.IO'],
    summary: `${MARKER} Backend developer with three years of reported professional experience. Builds Node.js APIs, PostgreSQL data flows, and real-time features. All employers and projects below are fictional.`,
    history: [{ company: 'Fictional Kerala Software Studio', title: 'Backend Developer', startDate: '2023-11', endDate: null }],
    education: [{ qualification: 'B.Tech in Computer Science', institution: 'Fictional Kerala Institute of Technology' }],
    projects: [{ name: 'Fictional Hiring API', description: 'Built a sample REST API with Node.js, Express.js, PostgreSQL, and Docker.' }],
    responsibilities: 'Design and maintain Node.js services, build REST APIs, model PostgreSQL data, review code, and collaborate with frontend engineers.',
    qualifications: 'Two to four years of relevant experience; practical Node.js, Express.js, PostgreSQL, and REST API knowledge.',
    question: 'Describe a REST API you built with Node.js and PostgreSQL.',
    answer: 'I built a fictional hiring API with Express.js, PostgreSQL, validation, and automated tests.',
  },
  {
    email: 'priya.react@example.com', name: 'Priya Raj', headline: 'Frontend Developer',
    experienceYears: 2, availability: 'NOW', salaryMin: 30_000,
    salaryMax: 45_000, category: 'Frontend Development', title: 'React Developer',
    jobMinimum: 1, jobMaximum: 3, jobSalaryMin: 25_000, jobSalaryMax: 45_000,
    skills: ['React', 'Next.js', 'TypeScript', 'JavaScript', 'Tailwind CSS', 'HTML', 'CSS', 'Git'],
    required: ['React', 'Next.js', 'TypeScript', 'Tailwind CSS'],
    preferred: ['Git', 'REST API integration', 'Zustand'],
    summary: `${MARKER} Frontend developer with two years of reported professional experience. Builds accessible React and Next.js interfaces with TypeScript. All employers and projects below are fictional.`,
    history: [{ company: 'Fictional Malabar Web Lab', title: 'Frontend Developer', startDate: '2024-11', endDate: null }],
    education: [{ qualification: 'B.Sc in Computer Science', institution: 'Fictional Kerala Digital College' }],
    projects: [{ name: 'Fictional Recruitment Dashboard', description: 'Created responsive React and Next.js views with TypeScript and Tailwind CSS.' }],
    responsibilities: 'Build accessible React and Next.js interfaces, integrate REST APIs, maintain reusable components, and review responsive layouts.',
    qualifications: 'One to three years of frontend experience; practical React, Next.js, TypeScript, and Tailwind CSS knowledge.',
    question: 'How do you handle accessible state changes in a React interface?',
    answer: 'I use semantic controls, keyboard support, visible state, and screen-reader announcements where appropriate.',
  },
] as const;

async function ensureSkill(name: string) {
  const normalizedName = normalizeSkill(name);
  const existing = await database.skill.findUnique({ where: { normalizedName } });
  if (existing) return existing;
  return database.skill.create({ data: { name, normalizedName, slug: `dev-test-${slugify(name)}` } });
}

async function ensureCandidate(fixture: (typeof fixtures)[number]) {
  let user = await database.user.findUnique({ where: { email: fixture.email }, include: { candidate: true } });
  if (user && (user.role !== 'CANDIDATE' || !user.candidate?.summary.includes(MARKER)))
    throw new Error(`Refusing to change a non-fixture account: ${fixture.email}`);
  if (!user) {
    const plan = await database.plan.findUniqueOrThrow({ where: { name: 'CANDIDATE_FREE' } });
    user = await database.user.create({
      data: {
        email: fixture.email, name: fixture.name, role: 'CANDIDATE',
        passwordHash: await bcrypt.hash(PASSWORD, 12), emailVerifiedAt: new Date(),
        candidate: { create: { summary: fixture.summary } },
        subscriptions: { create: { planId: plan.id } },
      },
      include: { candidate: true },
    });
  }
  const login = await api('post', '/auth/login', undefined, { email: fixture.email, password: PASSWORD }) as { accessToken: string };
  const token = login.accessToken;
  const currentProfile = await database.candidateProfile.findUniqueOrThrow({
    where: { userId: user.id }, include: { skills: { include: { skill: true } } },
  });
  const sameSkills = fixture.skills.every((skill) => currentProfile.skills.some((entry) => entry.skill.normalizedName === normalizeSkill(skill)));
  if (!(currentProfile.headline === fixture.headline && currentProfile.summary === fixture.summary &&
    currentProfile.visibility === 'VERIFIED_RECRUITERS' && currentProfile.openToWork &&
    currentProfile.availability === fixture.availability && currentProfile.salaryMin === fixture.salaryMin &&
    currentProfile.skills.length === fixture.skills.length && sameSkills)) await api('patch', '/candidates/me', token, {
    headline: fixture.headline, summary: fixture.summary, experienceYears: fixture.experienceYears,
    country: 'IN', city: 'Kerala', timezone: 'Asia/Kolkata', visibility: 'VERIFIED_RECRUITERS',
    openToWork: true, availability: fixture.availability, invitationsEnabled: true,
    invitationEmailEnabled: false, salaryVisible: false, workModes: ['REMOTE'],
    employmentTypes: ['FULL_TIME'], authorizedCountries: ['IN'], salaryMin: fixture.salaryMin,
    currency: 'INR', salaryPeriod: 'MONTHLY', skills: [...fixture.skills],
    history: [...fixture.history], education: [...fixture.education], projects: [...fixture.projects],
  });
  return { user, token };
}

async function ensureResume(userId: string, token: string, fixture: (typeof fixtures)[number]) {
  const filename = `${fixture.name.replace(' ', '-')}-DEV-TEST.pdf`;
  const existing = await database.resume.findFirst({ where: { userId, name: filename } });
  if (existing) return existing;
  const lines = [fixture.name, fixture.headline, 'DEVELOPMENT TEST DATA - fictional professional profile',
    `Reported experience: ${fixture.experienceYears} years`, `Skills: ${fixture.skills.join(', ')}`,
    fixture.summary, fixture.history[0].title, fixture.projects[0].description];
  const result = await request(app).post(`${env.API_PREFIX}/resumes`).set('Authorization', `Bearer ${token}`)
    .attach('file', textPdf(lines), { filename, contentType: 'application/pdf' });
  if (!result.body.success) throw new Error(`Resume upload failed: ${result.status} ${result.body.error?.code}`);
  return result.body.data as { id: string };
}

async function ensureJob(companyId: string, recruiterToken: string, fixture: (typeof fixtures)[number]) {
  const existing = await database.job.findFirst({ where: { companyId, title: fixture.title, summary: { contains: MARKER } } });
  if (existing) {
    if (existing.status !== 'PUBLISHED') await api('patch', `/jobs/${existing.id}/status`, recruiterToken, { status: 'PUBLISHED' });
    return existing;
  }
  const category = await database.category.findFirstOrThrow({ where: { name: fixture.category } });
  const questionId = randomUUID();
  const data = await api('post', '/jobs', recruiterToken, {
    companyId, categoryId: category.id, title: fixture.title,
    summary: `${MARKER} Fictional Connectrader vacancy for local API testing.`,
    description: `${MARKER} Connectrader seeks a ${fixture.title} to build clear, maintainable products. Responsibilities: ${fixture.responsibilities} Qualifications: ${fixture.qualifications} This posting and its hiring activity are synthetic development data.`,
    employmentType: 'FULL_TIME', workMode: 'REMOTE', minimumExperience: fixture.jobMinimum,
    worldwide: false, eligibleCountries: ['IN'], authorizationRequired: false,
    salaryMin: fixture.jobSalaryMin, salaryMax: fixture.jobSalaryMax, currency: 'INR',
    salaryPeriod: 'MONTHLY', salaryVisible: true, resumeRequired: true, coverLetterRequired: true,
    deadline: new Date(Date.now() + 60 * 86400_000).toISOString(),
    requiredSkills: [...fixture.required], preferredSkills: [...fixture.preferred],
    screeningQuestions: [{ id: questionId, text: fixture.question, type: 'LONG_TEXT', required: true, options: [] }],
    details: {
      maximumExperience: fixture.jobMaximum, responsibilities: fixture.responsibilities,
      requiredQualifications: fixture.qualifications,
      preferredQualifications: `Preferred familiarity with ${fixture.preferred.join(', ')}.`,
      instructions: 'This is a development-only test vacancy. Synthetic applications only.',
    },
  }) as { id: string };
  await api('patch', `/jobs/${data.id}/status`, recruiterToken, { status: 'PUBLISHED' });
  return database.job.findUniqueOrThrow({ where: { id: data.id } });
}

async function generateLetter(token: string, jobId: string, resumeId: string, userId: string) {
  const previous = await database.coverLetter.findFirst({ where: { userId, jobId }, orderBy: { createdAt: 'desc' } });
  if (previous) return previous.text;
  const queued = await api('post', '/ai/tasks', token, { kind: 'COVER_LETTER', jobId, resumeId, tone: 'PROFESSIONAL' }) as { taskId: string };
  for (let attempt = 0; attempt < 60; attempt++) {
    const task = await database.aiTask.findUniqueOrThrow({ where: { id: queued.taskId } });
    if (task.status === 'COMPLETED') {
      const output = task.output as { text?: string } | null;
      if (!output?.text) throw new Error('AI cover letter completed without text.');
      return output.text;
    }
    if (task.status === 'FAILED') throw new Error(`AI cover letter failed: ${task.error}`);
    await processOneAiTask();
    await delay(500);
  }
  throw new Error('AI cover letter did not complete.');
}

async function waitForMatching(jobId: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const task = await database.jobMatchingTask.findUnique({ where: { jobId } });
    if (task?.status === 'COMPLETED') return;
    if (task?.status === 'FAILED') throw new Error(`Matching failed for ${jobId}: ${task.error}`);
    if (task?.status === 'PENDING') await processOneMatchingTask();
    await delay(500);
  }
  throw new Error(`Matching did not complete for ${jobId}.`);
}

async function waitForAiTask(taskId: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const task = await database.aiTask.findUniqueOrThrow({ where: { id: taskId } });
    if (task.status === 'COMPLETED') return task;
    if (task.status === 'FAILED') throw new Error(`AI task failed: ${task.kind} ${task.error}`);
    await processOneAiTask();
    await delay(500);
  }
  throw new Error(`AI task ${taskId} did not complete.`);
}

async function main() {
  const company = await database.company.findFirstOrThrow({ where: { name: { equals: 'connectrader', mode: 'insensitive' } }, include: { memberships: true } });
  const owner = company.memberships.find((member) => member.role === 'OWNER' && member.active && !member.removedAt);
  if (!owner) throw new Error('Connectrader has no active owner.');
  const adminEmail = process.env.SEED_ADMIN_EMAIL;
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  if (!adminEmail || !adminPassword) throw new Error('Configure the existing development administrator credentials.');
  const admin = await api('post', '/auth/login', undefined, { email: adminEmail, password: adminPassword }) as { accessToken: string };
  if (company.verification !== 'VERIFIED') await api('patch', `/admin/companies/${company.id}/verification`, admin.accessToken, {
    status: 'VERIFIED', reason: 'Approved by authorized local development administrator for synthetic hiring workflow test.',
  });
  const ownerUser = await database.user.findUniqueOrThrow({ where: { id: owner.userId }, include: { recruiter: true } });
  if (!ownerUser.recruiter?.approved) await api('patch', `/admin/recruiters/${ownerUser.id}/approval`, admin.accessToken, { approved: true });
  const session = await temporaryRecruiterToken(owner.userId);
  try {
    const output = [];
    for (const fixture of fixtures) {
      for (const skill of [...fixture.skills, ...fixture.required, ...fixture.preferred]) await ensureSkill(skill);
      const candidate = await ensureCandidate(fixture);
      const resume = await ensureResume(candidate.user.id, candidate.token, fixture);
      const job = await ensureJob(company.id, session.token, fixture);
      // The durable matching worker calculates discovery scores from confirmed profile and vacancy facts.
      await waitForMatching(job.id);
      const applicationExisting = await database.application.findUnique({ where: { candidateId_jobId: { candidateId: candidate.user.id, jobId: job.id } } });
      let letter = applicationExisting?.coverLetter;
      if (!letter) letter = await generateLetter(candidate.token, job.id, resume.id, candidate.user.id);
      const question = (job.screeningQuestions as { id: string }[])[0];
      const application = applicationExisting ?? await api('post', '/applications', candidate.token, {
        jobId: job.id, resumeId: resume.id, coverLetter: letter,
        answers: [{ questionId: question.id, answer: fixture.answer }], consent: true,
      }) as { id: string; conversation?: { id: string } };
      const conversation = await database.conversation.findUniqueOrThrow({ where: { applicationId: application.id } });
      const clientId = randomUUID();
      if (!(await database.message.findFirst({ where: { conversationId: conversation.id, text: `${MARKER} Thank you for reviewing my ${fixture.title} application.` } })))
        await api('post', `/conversations/${conversation.id}/messages`, candidate.token, { clientId, text: `${MARKER} Thank you for reviewing my ${fixture.title} application.` });
      if (!(await database.message.findFirst({ where: { conversationId: conversation.id, text: `${MARKER} We received your ${fixture.title} application and will review it.` } })))
        await api('post', `/conversations/${conversation.id}/messages`, session.token, {
          clientId: randomUUID(), text: `${MARKER} We received your ${fixture.title} application and will review it.`,
        });
      if (fixture.title === 'Node.js Developer') {
        const current = await database.application.findUniqueOrThrow({ where: { id: application.id } });
        if (current.status === 'SUBMITTED')
          await api('patch', `/applications/${application.id}/status`, session.token, { status: 'SHORTLISTED' });
        const interview = await database.interview.findFirst({ where: { applicationId: application.id } });
        if (!interview) await api('post', '/interviews', session.token, {
          applicationId: application.id, title: `${MARKER} Node.js technical screening`, type: 'TECHNICAL',
          round: 'TECHNICAL', scheduledAt: new Date(Date.now() + 7 * 86400_000).toISOString(),
          timezone: 'Asia/Kolkata', duration: 45,
          instructions: 'Synthetic development interview. No meeting link or real interview is arranged.',
        });
      }
      const match = await database.match.findUnique({ where: { candidateId_jobId: { candidateId: candidate.user.id, jobId: job.id } } });
      const saved = await database.application.findUniqueOrThrow({ where: { id: application.id } });
      output.push({ candidate: fixture.name, email: fixture.email, candidateId: candidate.user.id, jobId: job.id,
        applicationId: application.id, conversationId: conversation.id, resumeId: resume.id,
        discoveryScore: match?.score ?? null, applicationScore: saved.relevanceScore,
        coverLetter: letter ? 'AI generated and submitted' : 'missing' });
    }
    for (const row of output) {
      await waitForMatching(row.jobId);
      const match = await database.match.findUnique({ where: { candidateId_jobId: { candidateId: row.candidateId, jobId: row.jobId } } });
      row.discoveryScore = match?.score ?? null;
      if (!match || match.score === null) throw new Error(`Missing calculated discovery match for ${row.candidate}.`);
      const queued = await api('post', '/ai/tasks', session.token, { kind: 'MATCH_EXPLANATION', matchId: match.id }) as { taskId: string };
      await waitForAiTask(queued.taskId);
    }
    const dashboard = await api('get', `/recruiters/me/dashboard?companyId=${company.id}`, session.token);
    const companyDashboard = await api('get', `/companies/${company.id}/dashboard`, session.token);
    const jobs = await api('get', `/recruiters/jobs?companyId=${company.id}`, session.token);
    const applicants = await api('get', `/recruiters/applications?companyId=${company.id}`, session.token);
    const matches = await api('get', `/recruiters/candidate-matches?companyId=${company.id}&jobId=${output[0].jobId}`, session.token);
    const notifications = await api('get', '/notifications', session.token) as unknown[];
    const evidence = { dashboard: Boolean(dashboard), companyDashboard: Boolean(companyDashboard),
      jobs: Boolean(jobs), applicants: Boolean(applicants), matches: Boolean(matches),
      notificationCount: notifications.length };
    console.log(JSON.stringify({ verification: evidence }));
    console.log(JSON.stringify({ companyId: company.id, recruiterId: owner.userId, fixtures: output }, null, 2));
  } finally {
    await database.session.update({ where: { id: session.sessionId }, data: { revokedAt: new Date() } });
  }
}

try { await main(); } finally { await database.$disconnect(); }
