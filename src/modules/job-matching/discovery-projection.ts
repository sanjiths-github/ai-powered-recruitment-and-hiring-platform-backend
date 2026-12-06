import type { Prisma } from '@prisma/client';
import { database, type Transaction } from '../../config/database.js';
import { assert } from '../../utils/errors.js';
import { hash } from '../../utils/crypto.js';
import type { Actor } from '../../types/express.js';
import { discoveryJob, discoverableCandidateWhere } from './discovery-policy.js';
import { configuredMatchingVersion, matchingWeights } from './matching-config.js';
import type { calculateProfileMatch } from './discovery-calculation.service.js';
import { jobInclude } from '../jobs/job.repository.js';

export const discoveryInclude = {
  candidate: {
    include: { user: { select: { name: true } }, skills: { include: { skill: true } } },
  },
  job: { include: { ...jobInclude, matchingTask: true } },
} satisfies Prisma.MatchInclude;
export type DiscoveryRow = Prisma.MatchGetPayload<{ include: typeof discoveryInclude }>;
export function matchIsStale(row: DiscoveryRow) {
  return (
    row.version !== configuredMatchingVersion ||
    row.candidateRevision?.getTime() !== row.candidate.updatedAt.getTime() ||
    row.jobRevision?.getTime() !== row.job.updatedAt.getTime()
  );
}
export function matchSourceKey(row: DiscoveryRow) {
  return hash(
    [
      row.id,
      row.candidate.updatedAt.toISOString(),
      row.job.updatedAt.toISOString(),
      row.version,
    ].join(':'),
  );
}
export async function discoveryMatchAccess(
  current: Actor,
  id: string,
  client: Transaction = database,
) {
  const row = await client.match.findUnique({ where: { id }, include: discoveryInclude });
  assert(row, 404, 'NOT_FOUND', 'Discoverable profile not found.');
  await discoveryJob(current, row.jobId, client);
  assert(
    await client.candidateProfile.findFirst({
      where: { userId: row.candidateId, ...discoverableCandidateWhere(row.job.companyId) },
      select: { userId: true },
    }),
    404,
    'PROFILE_UNAVAILABLE',
    'This profile is no longer available for discovery.',
  );
  return row;
}

// 1. Explicit public-professional projection; no contact details or document paths.
export function projectDiscovery(
  row: DiscoveryRow,
  invitation?: { id: string; status: string; expiresAt: Date },
  application?: { id: string; status: string; conversation: { id: string } | null },
) {
  const profile = row.candidate;
  const stale = matchIsStale(row);
  const raw = row.breakdown as ReturnType<typeof calculateProfileMatch>;
  const names = new Map([
    ...row.job.skills.map((s) => [s.skillId, s.skill.name] as const),
    ...profile.skills.map((s) => [s.skillId, s.skill.name] as const),
  ]);
  const labels = (ids: string[] | undefined) =>
    (ids ?? []).map((id) => names.get(id) ?? 'Retired skill');
  const required = row.job.skills.filter((s) => s.requirement === 'REQUIRED').map((s) => s.skillId),
    preferred = row.job.skills.filter((s) => s.requirement === 'PREFERRED').map((s) => s.skillId);
  const status =
    invitation?.status === 'PENDING' && invitation.expiresAt <= new Date()
      ? 'EXPIRED'
      : invitation?.status;
  const matching = {
    ...raw,
    matchScore: stale ? null : row.score,
    version: row.version,
    weights: matchingWeights,
    calculatedAt: row.updatedAt.toISOString(),
    source: 'Current candidate-confirmed discoverable profile and current vacancy requirements',
    matchedRequiredSkills: labels(raw.matchedRequiredSkills),
    missingRequiredSkills: labels(raw.missingRequiredSkills),
    matchedPreferredSkills: labels(raw.matchedPreferredSkills),
    missingPreferredSkills: labels(raw.missingPreferredSkills),
    additionalSkills: profile.skills
      .filter((s) => ![...required, ...preferred].includes(s.skillId))
      .map((s) => s.skill.name),
    isStale: stale,
    semanticRelevance: null,
  };
  return {
    id: row.id,
    job: {
      id: row.jobId,
      title: row.job.title,
      companyId: row.job.companyId,
      companyName: row.job.company.name,
      minimumExperience: row.job.minimumExperience,
    },
    candidate: {
      id: profile.userId,
      name: profile.user.name,
      headline: profile.headline,
      summary: profile.summary,
      experienceYears: profile.experienceYears,
      relevantExperienceYears: null,
      country: profile.country,
      city: profile.city,
      timezone: profile.timezone,
      workModes: profile.workModes,
      employmentTypes: profile.employmentTypes,
      availability: profile.availability,
      history: profile.history,
      education: profile.education,
      projects: profile.projects,
      salary:
        profile.salaryVisible && profile.salaryMin !== null
          ? { minimum: profile.salaryMin, currency: profile.currency, period: profile.salaryPeriod }
          : null,
      skills: profile.skills.map((s) => ({
        id: s.skillId,
        name: s.skill.name,
        evidence: 'CANDIDATE_CONFIRMED',
        requirement: required.includes(s.skillId)
          ? 'REQUIRED'
          : preferred.includes(s.skillId)
            ? 'PREFERRED'
            : 'ADDITIONAL',
      })),
    },
    matching,
    analysisStatus: stale ? 'OUTDATED' : row.score === null ? 'UNAVAILABLE' : 'COMPLETED',
    invitation: invitation ? { ...invitation, status } : null,
    application: application ?? null,
    availableActions: {
      viewProfile: true,
      inviteToApply: !application && !invitation && profile.invitationsEnabled,
      message: Boolean(application?.conversation),
    },
    restrictions: {
      resume: 'Resume available after the candidate submits an application.',
      contact: 'Messaging is available only through an existing application.',
      experience: 'Reported total experience; role-specific duration is unconfirmed.',
    },
  };
}
export type DiscoveryProjection = ReturnType<typeof projectDiscovery>;
export function discoveryAiSource(row: DiscoveryRow) {
  const projected = projectDiscovery(row);
  return JSON.stringify({
    confirmed: {
      skills: projected.candidate.skills.map((s) => s.name),
      experienceYears: projected.candidate.experienceYears,
      workModes: projected.candidate.workModes,
      employmentTypes: projected.candidate.employmentTypes,
    },
    numericalAnalysis: {
      matchedRequiredSkills: projected.matching.matchedRequiredSkills,
      missingRequiredSkills: projected.matching.missingRequiredSkills,
      matchedPreferredSkills: projected.matching.matchedPreferredSkills,
      missingPreferredSkills: projected.matching.missingPreferredSkills,
      scoreBreakdown: projected.matching.scoreBreakdown,
    },
    submittedResumeEvidence: [],
  });
}
