import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  interviewQuestionBank,
  prepareInterview,
} from '../../src/modules/ai/interview-preparation.js';
import { professionalAiSource } from '../../src/modules/applications/applicant-analysis.js';
import type { AiProvider } from '../../src/modules/ai/providers/ai-provider.interface.js';
import { OllamaProvider } from '../../src/modules/ai/providers/ollama.provider.js';
import { validateDraftNumbers } from '../../src/modules/ai/source-validator.js';
afterEach(() => vi.unstubAllGlobals());

const source = JSON.stringify({
  confirmed: { skills: ['Node.js', 'React'], experienceYears: 3 },
  jobRequirements: { title: 'Backend Developer', requiredSkills: ['Node.js', 'PostgreSQL'] },
  professionalProjects: [{ name: 'Synthetic API', description: 'A Node.js API with tests.' }],
  submittedResumeEvidence: ['Created a Node.js API with tests.'],
  numericalAnalysis: { matchedRequiredSkills: ['Node.js'], missingRequiredSkills: ['PostgreSQL'] },
});
const selector: AiProvider = {
  health: async () => ({ available: true, modelInstalled: true }),
  generate: async <T>(_instruction: string, input: string, schema: z.ZodType<T>) => {
    const bank = JSON.parse(input) as { questions: { id: string; category: string }[] };
    return schema.parse(
      Object.fromEntries(
        ['TECHNICAL', 'PRACTICAL', 'EXPERIENCE', 'BEHAVIORAL', 'CLARIFICATION'].map((category) => [
          category,
          bank.questions
            .filter((q) => q.category === category)
            .slice(0, category === 'TECHNICAL' ? 2 : 1)
            .map((q) => q.id),
        ]),
      ),
    );
  },
};
it('grounds interview prompts in this role and labels missing evidence without assuming inability', () => {
  const bank = interviewQuestionBank(source);
  expect(bank.questions.some((q) => q.topic === 'React')).toBe(false);
  expect(bank.questions.some((q) => q.question.includes('event loop'))).toBe(true);
  const gap = bank.questions.find((q) => q.category === 'CLARIFICATION')!;
  expect(gap.evidence).toContain('not evidenced');
  expect(gap.question).toContain('Have you used it');
  expect(bank.questions.find((q) => q.category === 'EXPERIENCE')!.question).toContain(
    'Synthetic API',
  );
});
it('provides a balanced, timed interview with source, follow-ups and observable listening cues', async () => {
  const result = await prepareInterview(source, 'TECHNICAL', 45, selector);
  const plan = result.interviewPlan;
  expect(new Set(plan.questions.map((q) => q.category)).size).toBe(5);
  expect(
    plan.questions.reduce(
      (sum, q) => sum + q.minutes,
      plan.openingMinutes + plan.candidateQuestionsMinutes,
    ),
  ).toBe(45);
  expect(plan.questions.every((q) => q.evidence && q.listenFor.length && q.followUps.length)).toBe(
    true,
  );
  expect(JSON.stringify(result)).not.toMatch(/"(?:hire|reject|score|personality)":/);
  expect(result.reviewRequired).toBe(true);
});
it('rejects invented question IDs rather than accepting generated claims or recommendations', async () => {
  const invalid: AiProvider = {
    ...selector,
    generate: async <T>(_i: string, _s: string, schema: z.ZodType<T>) =>
      schema.parse({
        TECHNICAL: ['invented'],
        PRACTICAL: [],
        EXPERIENCE: [],
        BEHAVIORAL: [],
        CLARIFICATION: [],
      }),
  };
  await expect(prepareInterview(source, 'TECHNICAL', 45, invalid)).rejects.toThrow();
});
it('keeps minimized JSON valid even with a long resume and excludes private identity details', () => {
  const minimized = professionalAiSource(
    null,
    { matchedRequiredSkills: ['Node.js'] },
    'private@example.test\nAge 23\nNode.js '.repeat(1000),
    ['Private Person'],
  );
  expect(() => JSON.parse(minimized)).not.toThrow();
  expect(minimized).not.toContain('private@example.test');
  expect(minimized).not.toContain('Age 23');
});
it('rejects a source that exceeds the model context before requesting inference', async () => {
  const provider = new OllamaProvider();
  await expect(
    provider.generate('Summarize facts', 'x'.repeat(100000), z.object({ text: z.string() })),
  ).rejects.toMatchObject({ code: 'AI_SOURCE_TOO_LARGE' });
});
it('reports missing models and malformed responses without accepting fake provider success', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response('{}', { status: 404 }))
    .mockResolvedValueOnce(new Response('{"unexpected":true}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const provider = new OllamaProvider();
  await expect(
    provider.generate('Draft', 'Fictional facts.', z.object({ text: z.string() })),
  ).rejects.toMatchObject({ code: 'AI_MODEL_MISSING' });
  await expect(
    provider.generate('Draft', 'Fictional facts.', z.object({ text: z.string() })),
  ).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT' });
});
it('rejects invented numeric promises in company and message drafts', () => {
  expect(() =>
    validateDraftNumbers('Founded in 2010 with 100 staff.', 'A software company.'),
  ).toThrow();
  expect(() => validateDraftNumbers('The budget is 1,500 USD.', 'Budget: 1500 USD.')).not.toThrow();
});
