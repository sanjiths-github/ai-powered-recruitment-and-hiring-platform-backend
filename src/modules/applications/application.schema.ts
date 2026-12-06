// 1. Sharing an application requires an explicit affirmative consent flag.
import { z } from 'zod';

export const answerSchema = z
  .object({
    questionId: z.string().uuid(),
    answer: z.union([
      z.string().max(5000),
      z.number().finite(),
      z.boolean(),
      z.array(z.string().max(200)).max(20),
    ]),
  })
  .strict();
export const applicationSchema = z
  .object({
    jobId: z.string().uuid(),
    invitationId: z.string().uuid().optional(),
    resumeId: z.string().uuid().optional(),
    coverLetter: z.string().max(15000).default(''),
    portfolioUrl: z
      .string()
      .url()
      .max(1000)
      .refine((value) => /^https?:\/\//i.test(value), 'Use an HTTP or HTTPS portfolio URL.')
      .optional(),
    answers: z.array(answerSchema).max(30).default([]),
    consent: z.literal(true),
  })
  .strict();
export const applicationStatusSchema = z
  .object({
    internalReason: z.string().trim().max(2000).optional(),
    status: z.enum([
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
  .strict();
