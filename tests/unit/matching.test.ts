// 1. Score tests verify domain behavior, especially unknown values and distinct skills.
import { describe, expect, it } from 'vitest';
import {
  calculateMatch,
  type MatchingCandidate,
  type MatchingJob,
} from '../../src/modules/job-matching/matching.engine.js';
import { normalizeSkill } from '../../src/modules/skills/skills.service.js';
import { experienceYears, validateResumeEvidence } from '../../src/modules/ai/source-validator.js';
import {
  validateAnswers,
  transitions,
} from '../../src/modules/applications/application.service.js';
import { randomUUID } from 'node:crypto';

const candidate: MatchingCandidate = {
  skills: ['node', 'postgres'],
  experienceYears: 3,
  country: 'IN',
  authorizedCountries: [],
  workModes: ['REMOTE'],
  employmentTypes: ['FULL_TIME'],
  salaryMin: null,
  currency: null,
  salaryPeriod: null,
};
const job: MatchingJob = {
  requiredSkills: ['node', 'postgres'],
  preferredSkills: [],
  minimumExperience: 2,
  worldwide: true,
  eligibleCountries: [],
  authorizationRequired: false,
  workMode: 'REMOTE',
  employmentType: 'FULL_TIME',
  salaryMax: null,
  currency: null,
  salaryPeriod: null,
};

describe('deterministic relevance', () => {
  it('redistributes unavailable optional weights without penalizing a full match', () => {
    const result = calculateMatch(candidate, job);
    expect(result.matchScore).toBe(100);
    expect(result.scoreBreakdown.salary).toBeNull();
  });
  it('reports unknown location separately from a high relevance score', () => {
    const result = calculateMatch(
      { ...candidate, country: null },
      { ...job, worldwide: false, eligibleCountries: ['IN'] },
    );
    expect(result.eligibilityStatus).toBe('UNKNOWN');
    expect(result.matchScore).toBe(100);
  });
  it('reports explicit geographical ineligibility', () => {
    expect(
      calculateMatch(candidate, { ...job, worldwide: false, eligibleCountries: ['US'] })
        .eligibilityStatus,
    ).toBe('INELIGIBLE');
  });
  it('never compares salaries across currencies', () => {
    const result = calculateMatch(
      { ...candidate, salaryMin: 1000, currency: 'INR', salaryPeriod: 'MONTHLY' },
      { ...job, salaryMax: 2000, currency: 'USD', salaryPeriod: 'MONTHLY' },
    );
    expect(result.salaryMatch).toBeNull();
  });
  it('does not equate distinct skill identifiers', () => {
    expect(
      calculateMatch(
        { ...candidate, skills: ['react-native'] },
        { ...job, requiredSkills: ['react'] },
      ).missingRequiredSkills,
    ).toEqual(['react']);
    expect(normalizeSkill(' C++ ')).not.toBe(normalizeSkill('C'));
    expect(normalizeSkill('Java')).not.toBe(normalizeSkill('JavaScript'));
  });
});

describe('source and lifecycle validation', () => {
  it('merges overlapping employment intervals', () => {
    expect(
      experienceYears([
        { startDate: '2020-01-01', endDate: '2022-01-01' },
        { startDate: '2021-01-01', endDate: '2023-01-01' },
      ]),
    ).toBeCloseTo(3, 1);
    expect(experienceYears([{ startDate: null, endDate: null }])).toBeNull();
  });
  it('rejects invented resume experience even when other evidence exists', () => {
    expect(() =>
      validateResumeEvidence(
        {
          skills: [],
          headline: null,
          education: [],
          experience: [
            {
              company: 'Invented Corp',
              title: 'Engineer',
              startDate: null,
              endDate: null,
              evidence: 'Engineer at Cedar',
            },
          ],
        },
        'Engineer at Cedar',
      ),
    ).toThrow();
  });
  it('requires typed answers and rejects answers for unknown questions', () => {
    const id = randomUUID();
    const questions = [
      { id, text: 'Available?', type: 'YES_NO' as const, required: true, options: [] },
    ];
    expect(() => validateAnswers(questions, [{ questionId: id, answer: false }])).not.toThrow();
    expect(() => validateAnswers(questions, [{ questionId: id, answer: 'yes' }])).toThrow();
    expect(() =>
      validateAnswers(questions, [{ questionId: randomUUID(), answer: true }]),
    ).toThrow();
  });
  it('keeps final decisions terminal', () => {
    expect(transitions.HIRED).toEqual([]);
    expect(transitions.REJECTED).toEqual([]);
  });
});
