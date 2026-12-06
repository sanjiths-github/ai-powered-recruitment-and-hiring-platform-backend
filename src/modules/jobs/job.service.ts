// 1. Job writes and lifecycle rules share a transactional service.
export { saveJob, changeJobStatus } from './job-write.service.js';
import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { database } from '../../config/database.js';
import { resolveSkills } from '../skills/skills.service.js';
import { jobInclude, publicJob } from './job.repository.js';
import type { searchSchema } from './job.schema.js';

// 3. PostgreSQL full-text search uses parameter binding; skill filters share normalized IDs.
export async function searchJobs(query: z.infer<typeof searchSchema>) {
  const where: Prisma.JobWhereInput = {
    status: 'PUBLISHED',
    deadline: { gt: new Date() },
    company: { verification: 'VERIFIED' },
    companyId: query.companyId,
    categoryId: query.categoryId,
    workMode: query.workMode,
    employmentType: query.employmentType,
    minimumExperience:
      query.candidateExperienceYears === undefined
        ? undefined
        : { lte: query.candidateExperienceYears },
  };
  if (query.q) {
    const ids = await database.$queryRaw<{ id: string }[]>`
      SELECT j.id FROM "Job" j JOIN "Company" c ON c.id = j."companyId"
      WHERE j.status = 'PUBLISHED' AND j.deadline > NOW() AND c.verification = 'VERIFIED'
      AND (to_tsvector('english', j.title || ' ' || j.description)
      @@ websearch_to_tsquery('english', ${query.q})
      OR to_tsvector('english', c.name) @@ websearch_to_tsquery('english', ${query.q}))
    `;
    where.id = { in: ids.map((row) => row.id) };
  }
  if (query.skills) {
    const skills = await resolveSkills(query.skills.split(',').filter(Boolean));
    const requirement = query.requiredOnly === 'true' ? ('REQUIRED' as const) : undefined;
    if (query.skillMatch === 'all') {
      where.AND = skills.map((skill) => ({ skills: { some: { skillId: skill.id, requirement } } }));
    } else {
      where.skills = { some: { skillId: { in: skills.map((skill) => skill.id) }, requirement } };
    }
  }
  if (query.country)
    where.OR = [{ worldwide: true }, { eligibleCountries: { has: query.country } }];
  if (query.minimumSalary !== undefined || query.sort.startsWith('salary')) {
    where.salaryVisible = true;
    where.currency = query.currency;
    where.salaryPeriod = query.salaryPeriod;
    where.salaryMin =
      query.minimumSalary !== undefined ? { gte: query.minimumSalary } : { not: null };
  }
  const orderBy: Prisma.JobOrderByWithRelationInput[] =
    query.sort === 'closing'
      ? [{ deadline: 'asc' }]
      : query.sort.startsWith('salary')
        ? [{ salaryMin: query.sort === 'salary-asc' ? 'asc' : 'desc' }]
        : [{ publishedAt: query.sort === 'oldest' ? 'asc' : 'desc' }];
  orderBy.push({ id: 'asc' });
  const [rows, total] = await Promise.all([
    database.job.findMany({
      where,
      include: jobInclude,
      orderBy,
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    database.job.count({ where }),
  ]);
  return { rows: rows.map(publicJob), total };
}
