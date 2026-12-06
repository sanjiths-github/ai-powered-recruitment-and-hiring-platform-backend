import { z } from 'zod';
import { publicProfileFields } from './recruiter-public.js';
const id = z.string().uuid();
export const recruiterIdentityProfileSchema = z
  .object({
    companyId: id,
    name: z.string().trim().min(2).max(100),
    headline: z.string().trim().max(200),
    designation: z.string().trim().max(120),
    biography: z.string().trim().max(5000),
    experienceYears: z.number().min(0).max(80),
    recruitmentYears: z.number().min(0).max(80),
    specialization: z.array(z.string().trim().min(1).max(100)).max(30),
    location: z.string().trim().max(200),
    linkedin: z.union([
      z.literal(''),
      z
        .string()
        .url()
        .max(500)
        .refine((v) => {
          const u = new URL(v);
          return (
            u.protocol === 'https:' && ['linkedin.com', 'www.linkedin.com'].includes(u.hostname)
          );
        }, 'Use an HTTPS LinkedIn profile URL.'),
    ]),
    publicFields: z.array(z.enum(publicProfileFields)).max(publicProfileFields.length),
  })
  .strict()
  .refine(
    (v) => v.recruitmentYears <= v.experienceYears,
    'Recruitment experience cannot exceed total professional experience.',
  );
