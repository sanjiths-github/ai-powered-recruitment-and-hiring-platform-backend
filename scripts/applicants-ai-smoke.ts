// Read-only provider smoke test. Fictional minimized source; no tasks, billing or decisions written.
import { executeAiTask } from '../src/modules/ai/ai.service.js';
import { professionalAiSource } from '../src/modules/applications/applicant-analysis.js';
import { database } from '../src/config/database.js';
const source = professionalAiSource(
  {
    headline: 'Backend developer',
    summary: 'Node.js API work',
    experienceYears: 3,
    country: null,
    city: null,
    authorizedCountries: [],
    workModes: ['REMOTE'],
    employmentTypes: ['FULL_TIME'],
    salaryMin: null,
    currency: null,
    salaryPeriod: null,
    skills: [{ id: 'fictional', name: 'Node.js' }],
    history: [],
    education: [],
    projects: [],
    searchText: '',
  },
  {
    matchedRequiredSkills: ['Node.js'],
    missingRequiredSkills: ['Docker'],
    scoreBreakdown: { requiredSkills: 40, experience: 20 },
    version: 'fictional-smoke',
  },
  'Skills\nNode.js API development',
  [],
);
try {
  for (const kind of [
    'APPLICATION_RESUME',
    'APPLICATION_SUMMARY',
    'APPLICATION_EXPLANATION',
    'APPLICATION_QUESTIONS',
  ]) {
    const output = (await executeAiTask({
      kind,
      input: { source, sourceHash: 'fictional-smoke' },
    })) as { facts?: unknown[]; clarificationQuestions?: unknown[] };
    console.log(
      `${kind}: validated (${output.facts?.length ?? 0} facts, ${output.clarificationQuestions?.length ?? 0} questions)`,
    );
  }
} finally {
  await database.$disconnect();
}
