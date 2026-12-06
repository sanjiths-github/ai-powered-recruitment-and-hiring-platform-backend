import { Prisma } from '@prisma/client';
import { database, transaction } from '../../config/database.js';
import type { Actor } from '../../types/express.js';
import { calculateMatch } from './matching.engine.js';
import { matchingWeights, configuredMatchingVersion } from './matching-config.js';
import { discoverableCandidateWhere, discoveryJob } from './discovery-policy.js';

const candidateInclude = { skills: true } as const;
const jobInclude = { skills: true } as const;
type Candidate = Prisma.CandidateProfileGetPayload<{ include: typeof candidateInclude }>;
type Job = Prisma.JobGetPayload<{ include: typeof jobInclude }>;

// 1. The same pure engine scores current discovery facts and submitted application facts.
export function calculateProfileMatch(candidate: Candidate, job: Job) {
  const result = calculateMatch(
    { ...candidate, skills: candidate.skills.map((s) => s.skillId) },
    {
      ...job,
      requiredSkills: job.skills.filter((s) => s.requirement === 'REQUIRED').map((s) => s.skillId),
      preferredSkills: job.skills
        .filter((s) => s.requirement === 'PREFERRED')
        .map((s) => s.skillId),
    },
    matchingWeights,
  );
  const available = Object.values(result.scoreBreakdown).some((value) => value !== null);
  return {
    ...result,
    matchScore: available ? result.matchScore : null,
    version: configuredMatchingVersion,
    weights: matchingWeights,
    experienceSource:
      'Candidate-confirmed reported total experience; role-specific duration is not established.',
    semanticRelevance: null,
  };
}

// 2. Keyset batches bound memory. Saving rechecks consent, revisions and the worker lease.
export async function runDiscoveryMatching(
  current: Actor,
  jobId: string,
  lease?: { revision: number; lockToken: string },
) {
  const job = await discoveryJob(current, jobId);
  let cursor: string | undefined;
  let processed = 0;
  while (processed < 500) {
    const candidates = await database.candidateProfile.findMany({
      where: {
        AND: [
          discoverableCandidateWhere(job.companyId),
          ...(job.skills.length
            ? [{ skills: { some: { skillId: { in: job.skills.map((s) => s.skillId) } } } }]
            : []),
        ],
      },
      include: candidateInclude,
      orderBy: { userId: 'asc' },
      ...(cursor ? { cursor: { userId: cursor }, skip: 1 } : {}),
      take: Math.min(50, 500 - processed),
    });
    if (!candidates.length) break;
    for (const candidate of candidates) {
      const result = calculateProfileMatch(candidate, job);
      await transaction(async (client) => {
        const freshCandidate = await client.candidateProfile.findFirst({
          where: { userId: candidate.userId, ...discoverableCandidateWhere(job.companyId) },
          select: { updatedAt: true },
        });
        const freshJob = await client.job.findFirst({
          where: {
            id: jobId,
            status: 'PUBLISHED',
            deadline: { gt: new Date() },
            company: { verification: 'VERIFIED' },
          },
          select: { updatedAt: true },
        });
        if (
          !freshCandidate ||
          !freshJob ||
          freshCandidate.updatedAt.getTime() !== candidate.updatedAt.getTime() ||
          freshJob.updatedAt.getTime() !== job.updatedAt.getTime()
        )
          return;
        if (
          lease &&
          !(await client.jobMatchingTask.findFirst({
            where: {
              jobId,
              revision: lease.revision,
              lockToken: lease.lockToken,
              status: 'RUNNING',
            },
          }))
        )
          return;
        const previous = await client.match.findUnique({
          where: { candidateId_jobId: { candidateId: candidate.userId, jobId } },
        });
        if (
          previous?.version === configuredMatchingVersion &&
          previous.candidateRevision?.getTime() === candidate.updatedAt.getTime() &&
          previous.jobRevision?.getTime() === job.updatedAt.getTime()
        )
          return;
        const history = previous
          ? [
              ...(Array.isArray(previous.history) ? previous.history : []),
              {
                score: previous.score,
                breakdown: previous.breakdown,
                version: previous.version,
                calculatedAt: previous.updatedAt.toISOString(),
              },
            ].slice(-5)
          : [];
        await client.match.upsert({
          where: { candidateId_jobId: { candidateId: candidate.userId, jobId } },
          create: {
            candidateId: candidate.userId,
            jobId,
            score: result.matchScore,
            breakdown: result,
            version: configuredMatchingVersion,
            createdAt: new Date(),
            candidateRevision: candidate.updatedAt,
            jobRevision: job.updatedAt,
          },
          update: {
            score: result.matchScore,
            breakdown: result,
            version: configuredMatchingVersion,
            candidateRevision: candidate.updatedAt,
            jobRevision: job.updatedAt,
            history: history as Prisma.InputJsonValue,
          },
        });
      });
      processed++;
    }
    cursor = candidates.at(-1)!.userId;
  }
  return { processed, poolLimit: 500 };
}

// 3. Candidate-owned job recommendations never expose another professional profile.
export async function candidateMatches(userId: string, page: number, limit: number) {
  const candidate = await database.candidateProfile.findUniqueOrThrow({
    where: { userId },
    include: candidateInclude,
  });
  const jobs = await database.job.findMany({
    where: {
      status: 'PUBLISHED',
      deadline: { gt: new Date() },
      company: { verification: 'VERIFIED' },
      skills: { some: { skillId: { in: candidate.skills.map((s) => s.skillId) } } },
    },
    include: jobInclude,
    take: 500,
    orderBy: { publishedAt: 'desc' },
  });
  const results = jobs
    .map((job) => ({ jobId: job.id, title: job.title, ...calculateProfileMatch(candidate, job) }))
    .sort((a, b) => (b.matchScore ?? -1) - (a.matchScore ?? -1));
  return {
    rows: results.slice((page - 1) * limit, page * limit),
    total: results.length,
    poolLimit: 500,
  };
}
