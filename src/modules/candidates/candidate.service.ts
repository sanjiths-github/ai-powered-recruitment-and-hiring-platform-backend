// 1. Explicit profile writes replace normalized skills in one transaction.
import type { z } from 'zod';
import { database, transaction } from '../../config/database.js';
import { resolveSkills } from '../skills/skills.service.js';
import type { candidateSchema } from './candidate.schema.js';
import { queueMatching } from '../jobs/job-write.service.js';
import { emitCompanyEvent } from '../companies/company-profile.service.js';

export async function updateCandidate(userId: string, input: z.infer<typeof candidateSchema>) {
  return transaction(async (client) => {
    const skills = await resolveSkills(input.skills, client);
    const { skills: _skills, ...profile } = input;
    await client.candidateSkill.deleteMany({ where: { candidateId: userId } });
    const updated = await client.candidateProfile.update({
      where: { userId },
      data: {
        ...profile,
        skills: { create: skills.map((skill) => ({ skillId: skill.id })) },
      },
      include: { skills: { include: { skill: true } } },
    });
    const jobs = await client.job.findMany({
      where: {
        status: 'PUBLISHED',
        deadline: { gt: new Date() },
        OR: [
          { matches: { some: { candidateId: userId } } },
          { skills: { some: { skillId: { in: skills.map((s) => s.id) } } } },
        ],
      },
      select: { id: true, recruiterId: true, companyId: true },
      take: 500,
    });
    for (const job of jobs) {
      await queueMatching(client, job.id, job.recruiterId, true);
      await emitCompanyEvent(client, job.companyId, 'candidate:visibility-updated', {
        jobId: job.id,
      });
    }
    return updated;
  });
}

export function profileCompletion(profile: {
  headline: string;
  summary: string;
  country: string | null;
  experienceYears: number | null;
  skills: unknown[];
}): number {
  const completed = [
    Boolean(profile.headline),
    Boolean(profile.summary),
    Boolean(profile.country),
    profile.experienceYears !== null,
    profile.skills.length > 0,
  ];
  return completed.filter(Boolean).length * 20;
}

export function candidateProfile(userId: string) {
  return database.candidateProfile.findUniqueOrThrow({
    where: { userId },
    include: { skills: { include: { skill: true } } },
  });
}
