import { expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  calculateScore,
  scheduleSchema,
  feedbackSchema,
} from '../../src/modules/interviews/interview.schema.js';
import { sendMessageSchema } from '../../src/modules/conversations/conversation.schema.js';
import { attachmentMime } from '../../src/modules/conversations/attachment-validation.js';

it('does not treat unassessed criteria as zero performance', () => {
  const scores = calculateScore([
    { key: 'technical', rating: 4, evidence: 'Observed design reasoning' },
    { key: 'practical', rating: null, evidence: '' },
  ]);
  expect(scores).toEqual({ score: 80, coverage: 30 });
  expect(calculateScore([{ key: 'technical', rating: null, evidence: '' }])).toEqual({
    score: null,
    coverage: 0,
  });
});
it('requires evidence for assessed ratings and rejects automatic hiring decisions', () => {
  const ratings = ['technical', 'problemSolving', 'experience', 'communication', 'practical'].map(
    (key) => ({ key, rating: 5, evidence: '' }),
  );
  expect(feedbackSchema.safeParse({ ratings, observations: 'Professional feedback' }).success).toBe(
    false,
  );
  expect(
    feedbackSchema.safeParse({
      ratings: ratings.map((r) => ({ ...r, evidence: 'Observed evidence' })),
      observations: 'Professional feedback',
      nextStep: 'HIRE',
    }).success,
  ).toBe(false);
});
it('accepts attachment-only messages but rejects empty messages and duplicate attachments', () => {
  const clientId = '10000000-0000-4000-8000-000000000001',
    attachmentIds = ['10000000-0000-4000-8000-000000000002'];
  expect(sendMessageSchema.safeParse({ clientId, attachmentIds }).success).toBe(true);
  expect(sendMessageSchema.safeParse({ clientId, text: ' ' }).success).toBe(false);
  expect(
    sendMessageSchema.safeParse({ clientId, attachmentIds: [...attachmentIds, ...attachmentIds] })
      .success,
  ).toBe(false);
});
it('validates DOCX structure and refuses unrelated ZIPs, macro packages and oversized entries', () => {
  const files = {
    '[Content_Types].xml': strToU8(
      '<Types>application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml</Types>',
    ),
    'word/document.xml': strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
    ),
  };
  expect(attachmentMime(Buffer.from(zipSync(files)))).toBe(
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  );
  expect(
    attachmentMime(Buffer.from(zipSync({ 'unrelated.txt': strToU8('unrelated') }))),
  ).toBeNull();
  expect(
    attachmentMime(Buffer.from(zipSync({ ...files, 'word/vbaProject.bin': new Uint8Array(1) }))),
  ).toBeNull();
  expect(
    attachmentMime(
      Buffer.from(zipSync({ ...files, 'word/oversized.xml': new Uint8Array(1024 * 1024 + 1) })),
    ),
  ).toBeNull();
  expect(attachmentMime(Buffer.from([]))).toBeNull();
});
it('validates future instants, IANA timezone and manually provided meeting links', () => {
  const base = {
    applicationId: '10000000-0000-4000-8000-000000000001',
    creationKey: '10000000-0000-4000-8000-000000000002',
    title: 'Technical interview',
    scheduledAt: new Date(Date.now() + 86400000).toISOString(),
    timezone: 'Asia/Kolkata',
    duration: 45,
    provider: 'ZOOM',
  };
  expect(scheduleSchema.safeParse(base).success).toBe(false);
  expect(
    scheduleSchema.safeParse({ ...base, meetingUrl: 'https://example.test/meeting' }).success,
  ).toBe(true);
  expect(
    scheduleSchema.safeParse({ ...base, provider: 'PHONE', timezone: 'Not/AZone' }).success,
  ).toBe(false);
});
