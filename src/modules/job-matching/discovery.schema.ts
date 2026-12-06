import { z } from 'zod';
export const discoveryQuery = z
  .object({
    companyId: z.string().uuid(),
    jobId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    limit: z.coerce
      .number()
      .int()
      .refine((n) => [5, 10, 20, 50].includes(n))
      .default(10),
    search: z.string().trim().max(160).optional(),
    minimumScore: z.coerce.number().min(0).max(100).default(0),
    maximumScore: z.coerce.number().min(0).max(100).default(100),
    minimumExperience: z.coerce.number().min(0).max(80).optional(),
    maximumExperience: z.coerce.number().min(0).max(80).optional(),
    requiredSkills: z.string().max(2000).optional(),
    preferredSkills: z.string().max(2000).optional(),
    skillMode: z.enum(['all', 'any']).default('all'),
    availability: z
      .enum([
        'NOW',
        'WITHIN_ONE_WEEK',
        'WITHIN_TWO_WEEKS',
        'WITHIN_ONE_MONTH',
        'LATER',
        'NOT_SPECIFIED',
      ])
      .optional(),
    workMode: z.enum(['REMOTE', 'HYBRID', 'ONSITE']).optional(),
    employmentType: z
      .enum(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'FREELANCE', 'INTERNSHIP', 'TEMPORARY'])
      .optional(),
    country: z.string().length(2).toUpperCase().optional(),
    timezone: z.string().max(100).optional(),
    portfolio: z.enum(['yes', 'no']).optional(),
    invitationStatus: z
      .enum(['NONE', 'PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED'])
      .optional(),
    applicationStatus: z
      .enum([
        'NONE',
        'EXISTS',
        'SUBMITTED',
        'VIEWED',
        'UNDER_REVIEW',
        'SHORTLISTED',
        'INTERVIEW_SCHEDULED',
        'OFFERED',
        'HIRED',
        'REJECTED',
        'WITHDRAWN',
      ])
      .optional(),
    analysis: z.enum(['CURRENT', 'OUTDATED', 'UNAVAILABLE']).optional(),
    includeUnscored: z.enum(['true', 'false']).default('true'),
    sort: z.enum(['score_desc', 'score_asc', 'experience', 'recent', 'name']).default('score_desc'),
  })
  .strict()
  .refine((q) => q.minimumScore <= q.maximumScore, 'Minimum score must not exceed maximum score.')
  .refine(
    (q) =>
      q.minimumExperience === undefined ||
      q.maximumExperience === undefined ||
      q.minimumExperience <= q.maximumExperience,
    'Minimum experience must not exceed maximum experience.',
  );
export const invitationInput = z
  .object({
    jobId: z.string().uuid(),
    candidateId: z.string().uuid(),
    message: z.string().trim().min(10).max(2000),
    expiresAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();
export const invitationQuery = z
  .object({
    companyId: z.string().uuid(),
    jobId: z.string().uuid().optional(),
    status: z.enum(['PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED']).optional(),
    search: z.string().trim().max(160).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();
