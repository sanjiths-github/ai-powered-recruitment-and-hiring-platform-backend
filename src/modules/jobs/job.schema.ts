// 1. Bounded job contracts keep AI suggestions separate from recruiter-confirmed requirements.
import { z } from 'zod';
import { paginationSchema } from '../../utils/http.js';
import { jobDetailsSchema } from './job-details.schema.js';

export const screeningQuestionSchema = z
  .object({
    id: z.string().uuid(),
    text: z.string().trim().min(3).max(1000),
    type: z.enum([
      'SHORT_TEXT',
      'LONG_TEXT',
      'YES_NO',
      'NUMBER',
      'SINGLE_CHOICE',
      'MULTIPLE_CHOICE',
    ]),
    required: z.boolean(),
    options: z.array(z.string().max(200)).max(20).default([]),
  })
  .strict()
  .refine(
    (question) =>
      !['SINGLE_CHOICE', 'MULTIPLE_CHOICE'].includes(question.type) || question.options.length >= 2,
    'Choice questions require options.',
  );

export const jobFields = z
  .object({
    companyId: z.string().uuid(),
    categoryId: z.string().uuid(),
    title: z.string().trim().min(3).max(180),
    summary: z.string().trim().max(1000).default(''),
    description: z.string().trim().min(30).max(30000),
    employmentType: z
      .enum(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'FREELANCE', 'INTERNSHIP', 'TEMPORARY'])
      .default('FULL_TIME'),
    workMode: z.enum(['REMOTE', 'HYBRID', 'ONSITE']).default('REMOTE'),
    minimumExperience: z.number().min(0).max(70).default(0),
    worldwide: z.boolean().default(true),
    eligibleCountries: z.array(z.string().length(2).toUpperCase()).max(200).default([]),
    authorizationRequired: z.boolean().default(false),
    salaryMin: z.number().nonnegative().nullable().default(null),
    salaryMax: z.number().nonnegative().nullable().default(null),
    currency: z.string().length(3).toUpperCase().nullable().default(null),
    salaryPeriod: z
      .enum(['HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'ANNUALLY', 'PROJECT_BASED'])
      .nullable()
      .default(null),
    salaryVisible: z.boolean().default(false),
    resumeRequired: z.boolean().default(true),
    coverLetterRequired: z.boolean().default(false),
    deadline: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
    requiredSkills: z.array(z.string().min(1).max(100)).min(1).max(50),
    preferredSkills: z.array(z.string().min(1).max(100)).max(50).default([]),
    screeningQuestions: z.array(screeningQuestionSchema).max(30).default([]),
    details: jobDetailsSchema.optional(),
  })
  .strict();

export const jobSchema = jobFields
  .refine(
    (job) =>
      job.details?.maximumExperience == null ||
      job.details.maximumExperience >= job.minimumExperience,
    'Maximum experience must be at least minimum experience.',
  )
  .refine(
    (job) => job.salaryMin === null || job.salaryMax === null || job.salaryMin <= job.salaryMax,
    'Invalid salary range.',
  )
  .refine(
    (job) =>
      (job.salaryMin === null && job.salaryMax === null) ||
      Boolean(job.currency && job.salaryPeriod),
    'Salary requires currency and period.',
  )
  .refine(
    (job) => job.worldwide || job.eligibleCountries.length > 0,
    'Restricted jobs require eligible countries.',
  )
  .refine(
    (job) =>
      new Set(job.screeningQuestions.map((question) => question.id)).size ===
      job.screeningQuestions.length,
    'Question identifiers must be unique.',
  );

// 2. Drafts require a title and category; missing publication fields remain incomplete.
export const draftJobSchema = jobFields.extend({
  description: z.string().max(30000).default(''),
  requiredSkills: z.array(z.string().min(1).max(100)).max(50).default([]),
  deadline: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .optional(),
});

export const searchSchema = paginationSchema
  .extend({
    q: z.string().max(200).optional(),
    skills: z.string().max(2000).optional(),
    skillMatch: z.enum(['any', 'all']).default('any'),
    requiredOnly: z.enum(['true', 'false']).default('false'),
    categoryId: z.string().uuid().optional(),
    companyId: z.string().uuid().optional(),
    workMode: z.enum(['REMOTE', 'HYBRID', 'ONSITE']).optional(),
    employmentType: z.string().max(30).optional(),
    country: z.string().length(2).toUpperCase().optional(),
    candidateExperienceYears: z.coerce.number().min(0).max(80).optional(),
    minimumSalary: z.coerce.number().nonnegative().optional(),
    currency: z.string().length(3).toUpperCase().optional(),
    salaryPeriod: z.string().max(20).optional(),
    sort: z.enum(['newest', 'oldest', 'closing', 'salary-asc', 'salary-desc']).default('newest'),
  })
  .refine(
    (query) =>
      (!query.sort.startsWith('salary') && query.minimumSalary === undefined) ||
      Boolean(query.currency && query.salaryPeriod),
    'Salary filtering and sorting require currency and salaryPeriod.',
  );

export const jobStatusSchema = z
  .object({ status: z.enum(['PUBLISHED', 'PAUSED', 'CLOSED', 'ARCHIVED']) })
  .strict();
