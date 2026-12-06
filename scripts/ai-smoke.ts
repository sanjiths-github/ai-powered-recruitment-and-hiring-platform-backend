// 1. Optional read-only checks against the real model use fictional source material only.
import { database } from '../src/config/database.js';
import { executeAiTask } from '../src/modules/ai/ai.service.js';
import { assert } from '../src/utils/errors.js';

const examples = [
  {
    kind: 'JOB_DESCRIPTION',
    input: {
      source:
        'We need a remote Node.js developer with 2 years of experience using Express.js and PostgreSQL. The role is full-time.',
    },
  },
  {
    kind: 'RESUME_ANALYSIS',
    input: {
      source:
        'Fictional Candidate\nNode.js Developer\nSkills: Node.js, PostgreSQL, React\nEngineer at Cedar Example from 2020-01-01 to 2022-01-01.\nBachelor of Science at Example University.',
    },
  },
  {
    kind: 'COVER_LETTER',
    input: {
      source: 'I build services with Node.js and PostgreSQL.',
      confirmedSkills: ['Node.js', 'PostgreSQL'],
      jobTitle: 'Backend Developer',
      companyName: 'Fictional Cedar',
      jobId: '00000000-0000-4000-8000-000000000001',
      jobDescription: 'Develop Node.js services using PostgreSQL.',
      tone: 'PROFESSIONAL',
    },
  },
];

try {
  for (const example of examples) {
    try {
      const output = await executeAiTask(example);
      assert(
        output &&
          typeof output === 'object' &&
          !Array.isArray(output) &&
          'reviewRequired' in output &&
          output.reviewRequired === true,
        500,
        'SMOKE_FAILED',
        'A reviewable result was expected.',
      );
      console.log(`${example.kind}: real-model schema and evidence validation passed.`);
    } catch (error) {
      console.log(
        `${example.kind}: failed (${error instanceof Error ? error.message : 'unknown error'}).`,
      );
      process.exitCode = 1;
    }
  }
} finally {
  await database.$disconnect();
}
