// Read-only live Ollama validation, using explicitly fictional authorized conversation fixtures.
import { writeFile } from 'node:fs/promises';
import { executeAiTask } from '../src/modules/ai/ai.service.js';
import { database } from '../src/config/database.js';
const source = JSON.stringify({
  jobTitle: 'Fictional Node.js Developer',
  messages: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      speaker: 'candidate',
      text: 'I have built Node.js APIs with PostgreSQL. Please share the technical interview topics.',
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      speaker: 'recruiter',
      text: 'The technical conversation will cover API validation, SQL transactions and automated tests. We have not arranged an interview date yet.',
    },
  ],
});
const results = [];
try {
  for (const kind of [
    'CONVERSATION_SUMMARY',
    'CONVERSATION_REPLY',
    'CONVERSATION_FOLLOW_UP',
    'MESSAGE_REWRITE',
    'RECRUITER_ACTIVITY_SUMMARY',
  ]) {
    const started = Date.now();
    try {
      const output = await executeAiTask({
        kind,
        input: {
          source:
            kind === 'RECRUITER_ACTIVITY_SUMMARY'
              ? JSON.stringify({
                  assignedJobs: 2,
                  postedJobs: 1,
                  upcomingInterviews: 1,
                  applicationStatuses: [{ status: 'SUBMITTED', count: 3 }],
                })
              : source,
          draft:
            'Please let us know if you have questions about preparing for the technical interview.',
        },
      });
      results.push({ kind, status: 'PASSED', durationMs: Date.now() - started, output });
    } catch (error) {
      results.push({
        kind,
        status: 'FAILED',
        durationMs: Date.now() - started,
        error: (error as Error).message,
      });
    }
  }
  await writeFile(
    'docs/private-recruitment-ai-results.json',
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        fixture: 'Fictional, read-only source; no business or billing records changed.',
        results,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify(
      results.map(({ kind, status, durationMs }) => ({ kind, status, durationMs })),
      null,
      2,
    ),
  );
  if (results.some((r) => r.status === 'FAILED')) process.exitCode = 1;
} finally {
  await database.$disconnect();
}
