import { z } from 'zod';
import { ApplicationStatus } from '@prisma/client';
export const applicantQuerySchema = z
  .object({
    companyId: z.string().uuid(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    limit: z.coerce
      .number()
      .refine((n) => [5, 10, 20, 50].includes(n))
      .default(5),
    jobId: z.string().uuid().optional(),
    status: z.enum(ApplicationStatus).optional(),
    search: z.string().trim().max(200).optional(),
    sort: z
      .enum([
        'latest',
        'oldest',
        'score-desc',
        'score-asc',
        'experience',
        'updated',
        'name-asc',
        'name-desc',
      ])
      .default('latest'),
    minimumMatchScore: z.coerce.number().min(0).max(100).optional(),
    maximumMatchScore: z.coerce.number().min(0).max(100).optional(),
    minExperience: z.coerce.number().min(0).max(80).optional(),
    maxExperience: z.coerce.number().min(0).max(80).optional(),
    skill: z.string().trim().max(100).optional(),
    requiredSkill: z.string().trim().max(100).optional(),
    preferredSkill: z.string().trim().max(100).optional(),
    salaryCompatibility: z.enum(['compatible', 'above-range', 'unknown']).optional(),
    qualification: z.string().trim().max(200).optional(),
    location: z.string().trim().max(120).optional(),
    workMode: z.enum(['REMOTE', 'HYBRID', 'ONSITE']).optional(),
    employmentType: z
      .enum(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'FREELANCE', 'INTERNSHIP', 'TEMPORARY'])
      .optional(),
    analysis: z.enum(['available', 'unavailable', 'outdated']).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .strict();
