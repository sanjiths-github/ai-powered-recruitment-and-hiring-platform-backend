// 1. Only candidate-confirmed professional fields may update a profile.
import { z } from 'zod';

export const candidateSchema = z
  .object({
    headline: z.string().trim().max(200),
    summary: z.string().trim().max(10000),
    experienceYears: z.number().min(0).max(80).nullable(),
    country: z.string().length(2).toUpperCase().nullable(),
    city: z.string().max(120).nullable().optional(),
    timezone: z.string().max(100).nullable().optional(),
    visibility: z.enum(['PRIVATE', 'VERIFIED_RECRUITERS']),
    openToWork: z.boolean(),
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
    invitationsEnabled: z.boolean().optional(),
    invitationEmailEnabled: z.boolean().optional(),
    salaryVisible: z.boolean().optional(),
    workModes: z.array(z.enum(['REMOTE', 'HYBRID', 'ONSITE'])).max(3),
    employmentTypes: z
      .array(z.enum(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'FREELANCE', 'INTERNSHIP', 'TEMPORARY']))
      .max(6),
    authorizedCountries: z.array(z.string().length(2).toUpperCase()).max(200).default([]),
    salaryMin: z.number().nonnegative().nullable().optional(),
    currency: z.string().length(3).toUpperCase().nullable().optional(),
    salaryPeriod: z
      .enum(['HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'ANNUALLY', 'PROJECT_BASED'])
      .nullable()
      .optional(),
    skills: z.array(z.string().max(100)).max(100),
    history: z
      .array(
        z
          .object({
            company: z.string().max(200),
            title: z.string().max(200),
            startDate: z.string().max(40).nullable(),
            endDate: z.string().max(40).nullable(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
    education: z
      .array(
        z.object({ qualification: z.string().max(300), institution: z.string().max(300) }).strict(),
      )
      .max(30)
      .optional(),
    projects: z
      .array(
        z
          .object({
            name: z.string().max(200),
            description: z.string().max(3000),
            url: z.string().url().optional(),
          })
          .strict(),
      )
      .max(30)
      .optional(),
  })
  .strict()
  .refine(
    (profile) => profile.salaryMin == null || Boolean(profile.currency && profile.salaryPeriod),
    'Salary requires a currency and period.',
  );
