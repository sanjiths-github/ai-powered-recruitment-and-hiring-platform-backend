// 1. Shared bounded contracts for the complete company profile. No permission fields are writable.
import { z } from 'zod';

export const httpUrl = z.union([
  z.literal(''),
  z
    .string()
    .url()
    .max(500)
    .refine(
      (value) => ['http:', 'https:'].includes(new URL(value).protocol),
      'Use an HTTP or HTTPS URL.',
    ),
]);
export const timezoneSchema = z
  .string()
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'Use a valid IANA timezone.');
const short = z.string().max(500);
const text = z.string().max(10000);
export const productSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(150),
    summary: short,
    description: text,
    category: z.string().max(100),
    website: httpUrl,
    imageId: z.string().uuid().nullable().optional(),
    public: z.boolean(),
  })
  .strict();
export const locationSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(150),
    type: z.enum(['OFFICE', 'HEADQUARTERS', 'REMOTE']),
    country: z.string().length(2).toUpperCase(),
    region: z.string().max(150),
    city: z.string().max(150),
    address: z.string().max(1000),
    postalCode: z.string().max(30),
    timezone: timezoneSchema,
    headquarters: z.boolean(),
    public: z.boolean(),
  })
  .strict();
export const aboutSchema = z
  .object({
    introduction: short,
    history: text,
    mission: text,
    vision: text,
    values: text,
    objectives: text,
    specializations: text,
    achievements: text,
    certifications: text,
    awards: text,
  })
  .strict();
export const cultureSchema = z
  .object({
    collaboration: text.optional(),
    careerDevelopment: text.optional(),
    remoteCollaboration: text.optional(),
    tags: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    description: text,
    teamEnvironment: text,
    leadershipStyle: text,
    communication: text,
    diversity: text,
    learning: text,
    workLifeBalance: text,
    recognition: text,
    socialActivities: text,
    community: text,
  })
  .strict();
export const benefitsSchema = z
  .object({
    ids: z.array(z.string().max(100)).max(40),
    description: text,
    noAdditionalBenefits: z.boolean(),
  })
  .strict()
  .refine(
    (value) => !value.noAdditionalBenefits || value.ids.length === 0,
    'Clear benefit selections when declaring no additional benefits.',
  );
const clock = z.union([
  z.literal(''),
  z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm, for example 09:00.'),
]);
export const policiesSchema = z
  .object({
    workingDays: z.array(z.enum(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'])).max(7),
    weeklyHours: z.number().min(0).max(80),
    startTime: clock,
    endTime: clock,
    timezone: timezoneSchema,
    flexible: z.boolean(),
    coreStart: clock,
    coreEnd: clock,
    weekends: text,
    shifts: text,
    remote: text,
    hybrid: text,
    overtime: text,
    leave: text,
    probation: text,
    travel: text,
  })
  .strict();
export const hiringSchema = z
  .object({
    overlapHours: z.number().min(0).max(24),
    visaSponsorship: z.boolean(),
    relocation: z.boolean(),
    internationalContractors: z.boolean(),
    salaryPeriod: z.enum(['', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'ANNUALLY', 'PROJECT_BASED']),
    experienceLevel: z.enum(['', 'ENTRY', 'JUNIOR', 'MID', 'SENIOR', 'LEAD']),
    recruitmentDays: z.number().int().min(0).max(365),
    deadlineDays: z.number().int().min(0).max(365),
    noticePreferences: short,
  })
  .strict();
export const processSchema = z
  .object({
    description: text,
    stages: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            label: z.string().min(1).max(150),
            status: z.enum([
              'SUBMITTED',
              'VIEWED',
              'UNDER_REVIEW',
              'SHORTLISTED',
              'INTERVIEW_SCHEDULED',
              'OFFERED',
              'HIRED',
              'REJECTED',
              'WITHDRAWN',
            ]),
          })
          .strict(),
      )
      .max(20),
    interviewDuration: z.number().min(5).max(480),
    interviewTypes: z.array(z.enum(['PHONE', 'VIDEO', 'IN_PERSON', 'TECHNICAL', 'HR'])).max(5),
    instructions: text,
    rescheduling: text,
  })
  .strict();
export const contactsSchema = z
  .object({
    recruitmentEmail: z.union([z.literal(''), z.string().email()]),
    publicEmail: z.boolean(),
    publicPhone: z.boolean(),
    socialLinks: z
      .array(
        z
          .object({
            kind: z.enum(['LinkedIn', 'GitHub', 'Instagram', 'Facebook', 'YouTube', 'Other']),
            url: httpUrl,
            public: z.boolean(),
          })
          .strict(),
      )
      .max(20),
  })
  .strict();
export const publicSectionsSchema = z
  .object({
    branding: z.boolean(),
    description: z.boolean(),
    products: z.boolean(),
    technologies: z.boolean(),
    culture: z.boolean(),
    benefits: z.boolean(),
    locations: z.boolean(),
    socialLinks: z.boolean(),
    jobs: z.boolean(),
    gallery: z.boolean(),
  })
  .strict();
export const extendedCompanyDetails = {
  ownershipType: z.string().max(100).optional(),
  employeeCount: z.number().int().min(0).max(10000000).optional(),
  secondaryIndustries: z.array(z.string().max(100)).max(20).optional(),
  about: aboutSchema.optional(),
  culture: cultureSchema.optional(),
  benefits: benefitsSchema.optional(),
  productsServices: z.array(productSchema).max(30).optional(),
  locations: z
    .array(locationSchema)
    .max(30)
    .refine(
      (rows) => rows.filter((row) => row.headquarters).length <= 1,
      'Choose only one primary headquarters.',
    )
    .optional(),
  contacts: contactsSchema.optional(),
  policies: policiesSchema.optional(),
  hiring: hiringSchema.optional(),
  recruitmentProcess: processSchema.optional(),
  visibility: z.enum(['DRAFT', 'PUBLIC', 'PRIVATE']).optional(),
  publicSections: publicSectionsSchema.optional(),
};

// 2. Supported benefit taxonomy is server-owned and reused by all company clients.
export const benefitOptions = [
  ['competitive-salary', 'Competitive salary', 'Compensation'],
  ['bonuses', 'Performance bonuses', 'Compensation'],
  ['internet', 'Internet allowance', 'Compensation'],
  ['retirement', 'Retirement contributions', 'Compensation'],
  ['equity', 'Employee stock options', 'Compensation'],
  ['health', 'Health insurance', 'Health'],
  ['dental', 'Dental insurance', 'Health'],
  ['wellness', 'Wellness allowance', 'Health'],
  ['annual-leave', 'Paid annual leave', 'Leave'],
  ['sick-leave', 'Paid sick leave', 'Leave'],
  ['parental-leave', 'Parental leave', 'Leave'],
  ['flexible-hours', 'Flexible hours', 'Leave'],
  ['remote-work', 'Remote working', 'Leave'],
  ['learning', 'Learning allowance', 'Development'],
  ['certification', 'Certification reimbursement', 'Development'],
  ['training', 'Paid training', 'Development'],
  ['mentorship', 'Mentorship', 'Development'],
  ['laptop', 'Company-provided laptop', 'Equipment'],
  ['home-office', 'Home office equipment', 'Equipment'],
  ['coworking', 'Coworking allowance', 'Equipment'],
  ['transport', 'Transportation allowance', 'Equipment'],
].map(([id, name, category]) => ({ id, name, category }));
