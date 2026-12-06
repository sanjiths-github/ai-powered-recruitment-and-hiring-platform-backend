import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { calculateMatch } from '../job-matching/matching.engine.js';
import {
  matchingWeights as weights,
  configuredMatchingVersion,
} from '../job-matching/matching-config.js';
import { hash } from '../../utils/crypto.js';

export const professionalSchema = z.object({
  submittedName: z.string().optional(),
  headline: z.string(),
  summary: z.string(),
  experienceYears: z.number().nullable(),
  country: z.string().nullable(),
  city: z.string().nullable(),
  authorizedCountries: z.array(z.string()),
  workModes: z.array(z.string()),
  employmentTypes: z.array(z.string()),
  salaryMin: z.number().nullable(),
  currency: z.string().nullable(),
  salaryPeriod: z.string().nullable(),
  skills: z.array(z.object({ id: z.string(), name: z.string() })),
  history: z.array(
    z.object({
      company: z.string(),
      title: z.string(),
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
    }),
  ),
  education: z.array(z.object({ qualification: z.string(), institution: z.string() })),
  projects: z.array(
    z.object({ name: z.string(), description: z.string(), url: z.string().optional() }),
  ),
  searchText: z.string(),
});
export type Professional = z.infer<typeof professionalSchema>;
type Profile = Prisma.CandidateProfileGetPayload<{
  include: { skills: { include: { skill: true } } };
}>;
export function snapshotProfessional(profile: Profile | null, name: string): Professional | null {
  if (!profile) return null;
  const parsed = professionalSchema.safeParse({
    ...profile,
    submittedName: name,
    skills: profile.skills.map((s) => ({ id: s.skillId, name: s.skill.name })),
    searchText: [
      name,
      profile.headline,
      profile.summary,
      profile.city,
      profile.country,
      ...profile.skills.map((s) => s.skill.name),
      JSON.stringify(profile.history),
      JSON.stringify(profile.education),
    ]
      .join(' ')
      .toLowerCase(),
  });
  return parsed.success ? parsed.data : null;
}
export const applicantCalculationVersion = configuredMatchingVersion;
export function analyzeSubmission(profile: Professional | null, snapshot: Prisma.JsonValue) {
  if (!profile) return null;
  if (
    !profile.skills.length &&
    profile.experienceYears === null &&
    !profile.workModes.length &&
    !profile.employmentTypes.length &&
    profile.salaryMin === null
  )
    return null;
  const job = snapshot as Record<string, unknown>;
  const skills = z
    .array(
      z.object({
        skillId: z.string(),
        requirement: z.string(),
        skill: z.object({ name: z.string() }),
      }),
    )
    .safeParse(job.skills);
  if (!skills.success) return null;
  const requirements = {
    requiredSkills: skills.data.filter((s) => s.requirement === 'REQUIRED').map((s) => s.skillId),
    preferredSkills: skills.data.filter((s) => s.requirement === 'PREFERRED').map((s) => s.skillId),
    minimumExperience: Number(job.minimumExperience ?? 0),
    worldwide: Boolean(job.worldwide),
    eligibleCountries: Array.isArray(job.eligibleCountries)
      ? (job.eligibleCountries as string[])
      : [],
    authorizationRequired: Boolean(job.authorizationRequired),
    workMode: String(job.workMode),
    employmentType: String(job.employmentType),
    salaryMax: typeof job.salaryMax === 'number' ? job.salaryMax : null,
    currency: typeof job.currency === 'string' ? job.currency : null,
    salaryPeriod: typeof job.salaryPeriod === 'string' ? job.salaryPeriod : null,
  };
  const result = calculateMatch(
    { ...profile, skills: profile.skills.map((s) => s.id) },
    requirements,
    weights,
  );
  const available = Object.values(result.scoreBreakdown).some((v) => v !== null);
  const display = (ids: string[]) =>
    ids.map((id) => skills.data.find((s) => s.skillId === id)?.skill.name ?? id);
  return {
    ...result,
    matchedRequiredSkills: display(result.matchedRequiredSkills),
    missingRequiredSkills: display(result.missingRequiredSkills),
    matchedPreferredSkills: display(result.matchedPreferredSkills),
    missingPreferredSkills: display(result.missingPreferredSkills),
    matchScore: available ? result.matchScore : null,
    version: applicantCalculationVersion,
    requirementsFingerprint: hash(JSON.stringify(requirements)),
    weights,
    additionalSkills: profile.skills
      .filter(
        (s) => ![...requirements.requiredSkills, ...requirements.preferredSkills].includes(s.id),
      )
      .map((s) => s.name),
    basis: 'SUBMISSION' as 'SUBMISSION' | 'CURRENT_VACANCY',
    semanticRelevance: null,
    source: 'Candidate-confirmed profile and vacancy requirements at submission',
    calculatedAt: new Date().toISOString(),
  };
}

/** Minimize AI input: taxonomy-confirmed skills, numeric professional facts, evidence snippets only. */
export function professionalAiSource(
  profile: Professional | null,
  analysis: unknown,
  resumeText: string,
  names: string[],
  jobSnapshot?: unknown,
) {
  const redact = (text: string) => {
    let value = text
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[contact removed]')
      .replace(/https?:\/\/\S+/gi, '[link removed]')
      .replace(/\+?\d[\d ().-]{7,}\d/g, '[contact removed]');
    for (const name of [
      ...names,
      ...(profile?.submittedName
        ? [profile.submittedName, ...profile.submittedName.split(' ')]
        : []),
    ].filter((n) => n.length > 2))
      value = value.replaceAll(name, '[identity removed]');
    return value
      .split(/[\r\n]/)
      .filter(
        (line) =>
          !/\b(age|born|birth|gender|religion|race|disabilit|marital|pregnan|family|ethnic|nationality|address|street|passport|visa)\w*/i.test(
            line,
          ),
      )
      .join('\n');
  };
  const skills = profile?.skills.map((s) => s.name).slice(0, 50) ?? [];
  const snippets = resumeText
    .split(/[\r\n]/)
    .filter((line) => skills.some((skill) => line.toLowerCase().includes(skill.toLowerCase())))
    .map((line) => redact(line))
    .filter(Boolean)
    .map((line) => line.slice(0, 400))
    .slice(0, 12);
  const job = jobSnapshot as
    | {
        title?: string;
        minimumExperience?: number;
        aiRequirementsBasis?: string;
        skills?: { name?: string; skill?: { name?: string }; requirement?: string }[];
      }
    | undefined;
  return JSON.stringify({
    confirmed: profile
      ? {
          skills,
          experienceYears: profile.experienceYears,
          workModes: profile.workModes,
          employmentTypes: profile.employmentTypes,
        }
      : null,
    submittedResumeEvidence: snippets,
    professionalProjects:
      profile?.projects.slice(0, 3).map((project) => ({
        name: redact(project.name).slice(0, 100),
        description: redact(project.description).slice(0, 300),
      })) ?? [],
    jobRequirements: job
      ? {
          basis: job.aiRequirementsBasis ?? 'SUBMISSION',
          title: redact(job.title ?? '').slice(0, 180),
          minimumExperience: job.minimumExperience ?? null,
          requiredSkills: (job.skills ?? [])
            .filter((s) => s.requirement === 'REQUIRED')
            .map((s) => s.name ?? s.skill?.name)
            .filter(Boolean)
            .slice(0, 30),
          preferredSkills: (job.skills ?? [])
            .filter((s) => s.requirement === 'PREFERRED')
            .map((s) => s.name ?? s.skill?.name)
            .filter(Boolean)
            .slice(0, 20),
        }
      : null,
    numericalAnalysis:
      analysis && typeof analysis === 'object'
        ? Object.fromEntries(
            Object.entries(analysis).filter(([key]) =>
              [
                'matchedRequiredSkills',
                'missingRequiredSkills',
                'matchedPreferredSkills',
                'missingPreferredSkills',
                'scoreBreakdown',
                'version',
              ].includes(key),
            ),
          )
        : analysis,
    evidenceLimit:
      'Only minimized professional facts are supplied. Missing evidence is unknown. No hiring verdict or personality inference is permitted.',
  });
}
