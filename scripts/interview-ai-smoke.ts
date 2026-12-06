// Read-only live Ollama audit using fictional professional evidence, feedback and practice answers.
import { writeFile } from 'node:fs/promises';
import { executeAiTask } from '../src/modules/ai/ai.service.js';
import { database } from '../src/config/database.js';
const professional = {
  confirmed: { skills: ['Node.js', 'PostgreSQL', 'React'], experienceYears: 3 },
  jobRequirements: {
    basis: 'SUBMISSION',
    title: 'Fictional Node.js Developer',
    minimumExperience: 2,
    requiredSkills: ['Node.js', 'PostgreSQL', 'Docker'],
    preferredSkills: ['React'],
  },
  numericalAnalysis: {
    matchedRequiredSkills: ['Node.js', 'PostgreSQL'],
    missingRequiredSkills: ['Docker'],
  },
  submittedResumeEvidence: [
    'Built fictional Node.js APIs using PostgreSQL transactions and automated tests.',
  ],
  professionalProjects: [
    {
      name: 'Fictional Hiring API',
      description: 'A fictional Node.js API with PostgreSQL transaction tests.',
    },
  ],
};
const feedback = [
  {
    id: 'fictional-feedback',
    observations: 'Explained a Node.js transaction failure and described an integration test.',
    clarification: 'Docker deployment was not assessed.',
    ratings: [
      { key: 'technical', rating: 4, evidence: 'Explained transaction rollback.' },
      { key: 'practical', rating: null, evidence: '' },
    ],
    coverage: 30,
    score: 80,
  },
];
const source = {
  professional,
  feedback,
  comparisons: [
    {
      id: 'fictional-one',
      professional: {
        headline: 'Backend Developer',
        skills: ['Node.js', 'PostgreSQL'],
        experienceYears: 3,
      },
      feedback,
    },
    {
      id: 'fictional-two',
      professional: {
        headline: 'API Developer',
        skills: ['Node.js', 'Docker'],
        experienceYears: 4,
      },
      feedback: [
        {
          observations: 'Described a Docker health check. Database transactions were not assessed.',
          coverage: 15,
          score: 80,
        },
      ],
    },
  ],
  interview: {
    title: 'Fictional technical interview',
    round: 'TECHNICAL',
    duration: 45,
    scheduledAt: '2026-12-08T09:30:00.000Z',
    timezone: 'Asia/Kolkata',
    company: 'Fictional QA Company',
    job: 'Fictional Node.js Developer',
    provider: 'GOOGLE_MEET',
    meetingUrl: null,
    instructions: 'Prepare a short explanation of one project.',
    status: 'SCHEDULED',
    candidateResponse: 'AWAITING',
  },
  question: 'How did you validate an API transaction?',
  answer: 'I tested a PostgreSQL rollback when the second update failed.',
};
const results = [];
try {
  for (const taskType of [
    'BRIEFING',
    'QUESTIONS',
    'SKILL_GAP',
    'DIFFICULTY',
    'AGENDA',
    'ASSESSMENT',
    'FOLLOW_UP',
    'FEEDBACK_SUMMARY',
    'COMPARISON',
    'DRAFT_INVITATION',
    'CANDIDATE_PRACTICE',
    'CANDIDATE_ANSWER',
  ]) {
    const start = Date.now();
    try {
      const safeSource = taskType.startsWith('CANDIDATE_')
        ? { ...source, feedback: [], comparisons: [] }
        : source;
      const output = await executeAiTask({
        kind: 'INTERVIEW_ASSIST',
        input: {
          taskType,
          source: JSON.stringify(safeSource),
          purpose: 'INVITATION',
          difficulty: 'INTERMEDIATE',
        },
      });
      results.push({ taskType, status: 'PASSED', durationMs: Date.now() - start, output });
      console.log(`${taskType}: PASSED`);
    } catch (error) {
      results.push({
        taskType,
        status: 'FAILED',
        durationMs: Date.now() - start,
        error: (error as Error).message,
      });
      console.log(`${taskType}: FAILED`);
    }
  }
  await writeFile(
    'docs/interview-ai-live-results.json',
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        fixture:
          'Fictional read-only audit; no calendar events, invitations, business records or billing changes.',
        results,
      },
      null,
      2,
    ),
  );
  if (results.some((r) => r.status === 'FAILED')) process.exitCode = 1;
} finally {
  await database.$disconnect();
}
