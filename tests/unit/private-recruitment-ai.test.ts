import { expect, it } from 'vitest';
import { generatePrivateAssistance } from '../../src/modules/ai/private-recruitment-ai.js';
import type { AiProvider } from '../../src/modules/ai/providers/ai-provider.interface.js';
const provider = (output: unknown): AiProvider => ({
  health: async () => ({ available: true, modelInstalled: true }),
  generate: async (_instruction, _source, schema) => schema.parse(output),
});
it('does not suggest nonexistent interviews or applications from zero recorded counts', async () => {
  const output = await generatePrivateAssistance(
    provider({
      activities: [
        'Prepare upcoming interviews',
        'Review submitted applications',
        'Review assigned vacancies',
      ],
    }),
    'RECRUITER_ACTIVITY_SUMMARY',
    JSON.stringify({
      assignedJobs: 0,
      postedJobs: 1,
      upcomingInterviews: 0,
      applicationStatuses: [{ status: 'HIRED', count: 1 }],
    }),
  );
  expect(output.text).toContain('None supported by these recorded counts');
  expect(output.text).not.toContain('Prepare upcoming interviews');
});
it('rejects a fabricated message ID and never turns model prose into a quoted conversation fact', async () => {
  const source = JSON.stringify({
    messages: [{ id: 'documented-message', text: 'Candidate-confirmed professional discussion.' }],
  });
  await expect(
    generatePrivateAssistance(
      provider({ selectedIds: ['invented-message'] }),
      'CONVERSATION_SUMMARY',
      source,
    ),
  ).rejects.toThrow();
  const output = await generatePrivateAssistance(
    provider({ selectedIds: ['documented-message'] }),
    'CONVERSATION_SUMMARY',
    source,
  );
  expect(output.text).toBe('Candidate-confirmed professional discussion.');
});
