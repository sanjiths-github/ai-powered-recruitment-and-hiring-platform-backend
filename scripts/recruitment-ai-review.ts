// 1. Read-only live task audit: fictional source only; no applications, credits or model downloads.
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { executeAiTask } from '../src/modules/ai/ai.service.js';
import { aiRequestSchema } from '../src/modules/ai/ai.schema.js';
import { taskPolicy } from '../src/modules/ai/task-policy.js';
import { professionalAiSource } from '../src/modules/applications/applicant-analysis.js';
import { ollama } from '../src/modules/ai/providers/ollama.provider.js';
import { database } from '../src/config/database.js';

const jobSource =
  'We need a remote Node.js developer with 2 years of experience using Express.js and PostgreSQL. This is a full-time role. Responsibilities include maintaining REST APIs and testing database transactions.';
const resumeSource =
  'Fictional Test Resume\nBackend Developer\nSkills: Node.js, PostgreSQL\nBackend Developer at Fictional Cedar from 2022-01-01 to 2024-01-01.\nBachelor of Computer Science at Fictional College.';
const professional = professionalAiSource(
  {
    headline: 'Backend Developer',
    summary: 'I build Node.js and PostgreSQL services.',
    experienceYears: 3,
    country: null,
    city: null,
    authorizedCountries: [],
    workModes: ['REMOTE'],
    employmentTypes: ['FULL_TIME'],
    salaryMin: null,
    currency: null,
    salaryPeriod: null,
    skills: [
      { id: 'node', name: 'Node.js' },
      { id: 'postgres', name: 'PostgreSQL' },
    ],
    projects: [
      {
        name: 'Fictional API',
        description: 'Created a Node.js API with PostgreSQL and transaction tests.',
      },
    ],
    education: [],
    history: [],
    searchText: '',
  },
  {
    matchedRequiredSkills: ['Node.js', 'PostgreSQL'],
    missingRequiredSkills: ['Docker'],
    matchedPreferredSkills: [],
    missingPreferredSkills: [],
    scoreBreakdown: { requiredSkills: 26.67, experience: 20 },
    version: 'fictional-audit',
  },
  resumeSource,
  [],
  {
    title: 'Backend Developer',
    minimumExperience: 2,
    skills: [
      { name: 'Node.js', requirement: 'REQUIRED' },
      { name: 'PostgreSQL', requirement: 'REQUIRED' },
      { name: 'Docker', requirement: 'REQUIRED' },
    ],
  },
);

const examples: Record<string, Record<string, unknown>> = {
  SKILL_EXTRACTION: { source: 'Build services using Node.js, Express.js and PostgreSQL.' },
  JOB_DESCRIPTION: { source: jobSource },
  JOB_IMPROVEMENT: { source: jobSource },
  JOB_SKILL_SUGGESTIONS: { source: jobSource },
  JOB_SCREENING: { source: jobSource },
  SCREENING_QUESTIONS: { source: jobSource },
  COMPANY_DESCRIPTION: {
    source:
      'Fictional Cedar is a technology company that builds web APIs using Node.js and PostgreSQL. Its team collaborates remotely.',
  },
  MESSAGE_DRAFT: {
    source:
      'Thank you for applying. Please describe an API project you worked on and the part you contributed.',
  },
  SEARCH_FILTERS: { source: 'Find remote Node.js jobs requiring 2 years of experience.' },
  RESUME_ANALYSIS: { source: resumeSource },
  COVER_LETTER: {
    source: 'I build services with Node.js and PostgreSQL.',
    confirmedSkills: ['Node.js', 'PostgreSQL'],
    jobSkills: ['Node.js', 'PostgreSQL'],
    jobTitle: 'Backend Developer',
    jobId: '00000000-0000-4000-8000-000000000001',
    companyName: 'Fictional Cedar',
    tone: 'PROFESSIONAL',
  },
  APPLICATION_RESUME: { source: professional },
  APPLICATION_SUMMARY: { source: professional },
  APPLICATION_EXPLANATION: { source: professional },
  APPLICATION_QUESTIONS: { source: professional, round: 'TECHNICAL', duration: 45 },
  MATCH_EXPLANATION: { source: professional },
  INVITATION_DRAFT: {
    source: professional,
    jobTitle: 'Backend Developer',
    companyName: 'Fictional Cedar',
    tone: 'PROFESSIONAL',
    fingerprint: 'fictional-audit',
  },
};
const results: unknown[] = [];
try {
  const inventory = await ollama.inventory();
  for (const kind of aiRequestSchema.options.map((option) => option.shape.kind.value)) {
    const started = performance.now();
    try {
      if (!examples[kind]) throw new Error(`No live fixture for ${kind}`);
      const output = await executeAiTask({ kind, input: examples[kind] as never });
      if (
        !output ||
        typeof output !== 'object' ||
        Array.isArray(output) ||
        (output as { reviewRequired?: boolean }).reviewRequired !== true
      )
        throw new Error('Expected a reviewable structured result.');
      const elapsedMs = Math.round(performance.now() - started);
      results.push({ kind, status: 'PASSED', model: taskPolicy(kind).model, elapsedMs, output });
      console.log(`${kind}: PASSED (${elapsedMs}ms)`);
    } catch (error) {
      results.push({
        kind,
        status: 'FAILED',
        model: taskPolicy(kind).model,
        elapsedMs: Math.round(performance.now() - started),
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      console.log(`${kind}: FAILED (${error instanceof Error ? error.message : 'Unknown error'})`);
      process.exitCode = 1;
    }
  }
  await writeFile(
    'docs/ai-live-results.json',
    JSON.stringify(
      {
        executedAt: new Date().toISOString(),
        fixture:
          'Fictional professional and job evidence; direct provider/schema audit, no business mutations',
        machine: {
          memoryGiB: Math.round(os.totalmem() / 1024 ** 3),
          freeMemoryGiB: Math.round(os.freemem() / 1024 ** 3),
          logicalCPUs: os.cpus().length,
        },
        inventory,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await database.$disconnect();
}
