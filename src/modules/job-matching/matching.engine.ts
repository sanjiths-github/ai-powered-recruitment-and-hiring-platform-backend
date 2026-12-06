// 1. Only professional facts affect relevance; identity and protected characteristics are absent.
export interface MatchingCandidate {
  skills: string[];
  experienceYears: number | null;
  country: string | null;
  authorizedCountries: string[];
  workModes: string[];
  employmentTypes: string[];
  salaryMin: number | null;
  currency: string | null;
  salaryPeriod: string | null;
}

export interface MatchingJob {
  requiredSkills: string[];
  preferredSkills: string[];
  minimumExperience: number;
  worldwide: boolean;
  eligibleCountries: string[];
  authorizationRequired: boolean;
  workMode: string;
  employmentType: string;
  salaryMax: number | null;
  currency: string | null;
  salaryPeriod: string | null;
}

export const defaultWeights = {
  requiredSkills: 40,
  preferredSkills: 10,
  experience: 20,
  workPreferences: 0,
  salary: 0,
};
export const calculationVersion = 'deterministic-v2-professional';

/** Unknown optional dimensions are removed from the denominator, never scored as zero. */
export function calculateMatch(
  candidate: MatchingCandidate,
  job: MatchingJob,
  weights = defaultWeights,
) {
  const owned = new Set(candidate.skills);
  const matchedRequiredSkills = job.requiredSkills.filter((skill) => owned.has(skill));
  const missingRequiredSkills = job.requiredSkills.filter((skill) => !owned.has(skill));
  const matchedPreferredSkills = job.preferredSkills.filter((skill) => owned.has(skill));
  const missingPreferredSkills = job.preferredSkills.filter((skill) => !owned.has(skill));
  const experienceMatch =
    candidate.experienceYears === null ? null : candidate.experienceYears >= job.minimumExperience;
  const salaryMatch =
    candidate.salaryMin !== null &&
    job.salaryMax !== null &&
    candidate.currency === job.currency &&
    candidate.salaryPeriod === job.salaryPeriod
      ? candidate.salaryMin <= job.salaryMax
      : null;
  const preferences = [
    candidate.workModes.length ? Number(candidate.workModes.includes(job.workMode)) : null,
    candidate.employmentTypes.length
      ? Number(candidate.employmentTypes.includes(job.employmentType))
      : null,
  ].filter((value): value is number => value !== null);

  // 2. Eligibility is reported separately; relevance never authorizes or rejects an application.
  let eligibilityStatus = 'ELIGIBLE';
  if (!job.worldwide) {
    eligibilityStatus =
      candidate.country === null
        ? 'UNKNOWN'
        : job.eligibleCountries.includes(candidate.country)
          ? 'ELIGIBLE'
          : 'INELIGIBLE';
  }
  if (job.authorizationRequired && eligibilityStatus !== 'INELIGIBLE') {
    eligibilityStatus =
      candidate.authorizedCountries.length === 0
        ? 'UNKNOWN'
        : job.eligibleCountries.some((country) => candidate.authorizedCountries.includes(country))
          ? eligibilityStatus
          : 'INELIGIBLE';
  }

  const dimensions: Record<keyof typeof defaultWeights, number | null> = {
    requiredSkills: job.requiredSkills.length
      ? matchedRequiredSkills.length / job.requiredSkills.length
      : null,
    preferredSkills: job.preferredSkills.length
      ? matchedPreferredSkills.length / job.preferredSkills.length
      : null,
    experience:
      candidate.experienceYears === null
        ? null
        : job.minimumExperience === 0
          ? 1
          : Math.min(candidate.experienceYears / job.minimumExperience, 1),
    workPreferences: null,
    salary: null,
  };
  const availableWeight = Object.entries(dimensions).reduce(
    (sum, [key, value]) => sum + (value === null ? 0 : weights[key as keyof typeof weights]),
    0,
  );
  const scoreBreakdown = Object.fromEntries(
    Object.entries(dimensions).map(([key, value]) => [
      key,
      value === null || availableWeight === 0
        ? null
        : Math.round(((value * weights[key as keyof typeof weights]) / availableWeight) * 10000) /
          100,
    ]),
  );
  const matchScore = Math.min(
    100,
    Math.round(
      Object.values(scoreBreakdown).reduce<number>((sum, value) => sum + (value ?? 0), 0) * 100,
    ) / 100,
  );
  return {
    matchScore,
    eligibilityStatus,
    matchedRequiredSkills,
    missingRequiredSkills,
    matchedPreferredSkills,
    missingPreferredSkills,
    experienceMatch,
    salaryMatch,
    workPreferenceMatch: preferences.length ? preferences.every((value) => value === 1) : null,
    scoreBreakdown,
    version: calculationVersion,
    explanation: `Matches ${matchedRequiredSkills.length} of ${job.requiredSkills.length} required skills and ${matchedPreferredSkills.length} of ${job.preferredSkills.length} preferred skills. This indicates relevance, not hiring probability.`,
  };
}
