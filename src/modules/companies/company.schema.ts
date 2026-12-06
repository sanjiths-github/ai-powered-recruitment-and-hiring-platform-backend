// 1. Explicit profile contracts exclude all administrator-controlled verification fields.
import { z } from 'zod';
import { extendedCompanyDetails, timezoneSchema } from './company-profile.schema.js';

// 2. Optional onboarding fields remain bounded and cannot change approval or membership.
const webUrl = z
  .string()
  .url()
  .max(500)
  .refine((value) => ['http:', 'https:'].includes(new URL(value).protocol));
export const companyDetailsSchema = z
  .object({
    ...extendedCompanyDetails,
    legalName: z.string().max(200).optional(),
    email: z.union([z.literal(''), z.string().email()]).optional(),
    phone: z.string().max(40).optional(),
    type: z.string().max(80).optional(),
    size: z.string().max(50).optional(),
    foundedYear: z.number().int().min(1600).max(2100).optional(),
    region: z.string().max(150).optional(),
    city: z.string().max(150).optional(),
    address: z.string().max(1000).optional(),
    timezone: z.string().max(100).optional(),
    tagline: z.string().max(200).optional(),
    products: z.string().max(3000).optional(),
    careersUrl: z.union([z.literal(''), webUrl]).optional(),
    workModes: z
      .array(z.enum(['REMOTE', 'HYBRID', 'ONSITE']))
      .max(3)
      .optional(),
    worldwide: z.boolean().optional(),
    countries: z.array(z.string().length(2).toUpperCase()).max(200).optional(),
    employmentTypes: z
      .array(z.enum(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'FREELANCE', 'INTERNSHIP', 'TEMPORARY']))
      .max(6)
      .optional(),
    timezones: z.array(timezoneSchema).max(30).optional(),
    currencies: z.array(z.string().length(3)).max(30).optional(),
    technologyIds: z.array(z.string().uuid()).max(100).optional(),
    setupStep: z.enum(['BRANDING', 'PREFERENCES', 'VERIFICATION', 'COMPLETE']).optional(),
  })
  .strict();

export const companySchema = z
  .object({
    name: z.string().trim().min(2).max(150),
    website: z
      .string()
      .url()
      .max(500)
      .refine((value) => ['http:', 'https:'].includes(new URL(value).protocol)),
    industry: z.string().trim().min(2).max(120),
    description: z.string().trim().min(20).max(10000),
    country: z
      .string()
      .length(2)
      .transform((value) => value.toUpperCase()),
    details: companyDetailsSchema.optional(),
  })
  .strict();

export const recruiterSchema = z
  .object({
    designation: z.string().trim().min(2).max(150),
    biography: z.string().trim().max(5000),
    phone: z.string().trim().min(7).max(30),
    experienceYears: z.number().min(0).max(80),
    specialization: z.array(z.string().max(100)).max(20),
    name: z.string().trim().min(2).max(120).optional(),
    details: z
      .object({
        timezone: z
          .string()
          .max(100)
          .refine((value) => {
            try {
              new Intl.DateTimeFormat('en', { timeZone: value });
              return true;
            } catch {
              return false;
            }
          }),
        linkedinUrl: webUrl.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const membershipSchema = z
  .object({
    email: z
      .string()
      .email()
      .transform((value) => value.toLowerCase()),
    role: z.enum(['HIRING_MANAGER', 'RECRUITER', 'VIEWER']),
  })
  .strict();
