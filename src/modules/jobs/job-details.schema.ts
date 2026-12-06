// 1. Vacancy-specific settings never write back to the central company profile.
import { z } from 'zod';
import { timezoneSchema } from '../companies/company-profile.schema.js';
const text = z.string().max(15000);
export const jobDetailsSchema = z
  .object({
    department: z.string().max(150).optional(),
    vacancies: z.number().int().min(1).max(10000).optional(),
    reference: z.string().max(100).optional(),
    experienceLevel: z
      .enum(['', 'INTERNSHIP', 'ENTRY', 'JUNIOR', 'MID', 'SENIOR', 'LEAD', 'MANAGER'])
      .optional(),
    maximumExperience: z.number().min(0).max(70).nullable().optional(),
    responsibilities: text.optional(),
    requiredQualifications: text.optional(),
    preferredQualifications: text.optional(),
    additionalInformation: text.optional(),
    education: z.string().max(1000).optional(),
    degreeRequired: z.boolean().optional(),
    certifications: z.array(z.string().max(150)).max(30).optional(),
    portfolioRequired: z.boolean().optional(),
    contractDuration: z.string().max(150).optional(),
    joiningDate: z.union([z.literal(''), z.iso.date()]).optional(),
    noticePeriod: z.string().max(500).optional(),
    weeklyHours: z.number().min(0).max(80).nullable().optional(),
    workingDays: z
      .array(z.enum(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']))
      .max(7)
      .optional(),
    flexible: z.boolean().optional(),
    officeId: z.string().uuid().nullable().optional(),
    hybridAttendance: z.string().max(500).optional(),
    timezones: z.array(timezoneSchema).max(30).optional(),
    overlapHours: z.number().min(0).max(24).nullable().optional(),
    internationalContractors: z.boolean().optional(),
    visaSponsorship: z.boolean().optional(),
    relocation: z.boolean().optional(),
    salaryNegotiable: z.boolean().optional(),
    compensation: z.string().max(3000).optional(),
    benefitIds: z.array(z.string().max(100)).max(40).optional(),
    benefitsDescription: z.string().max(5000).optional(),
    instructions: z.string().max(5000).optional(),
  })
  .strict();
