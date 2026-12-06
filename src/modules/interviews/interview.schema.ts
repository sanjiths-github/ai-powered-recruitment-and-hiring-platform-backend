import { z } from 'zod';
export const timezoneSchema = z
  .string()
  .max(100)
  .refine((v) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: v });
      return true;
    } catch {
      return false;
    }
  }, 'Choose an IANA timezone.');
export const startSchema = z.iso
  .datetime({ offset: true })
  .transform((v) => new Date(v))
  .refine((v) => v > new Date(), 'Choose a future interview time.');
export const scheduleSchema = z
  .object({
    applicationId: z.string().uuid(),
    creationKey: z.string().uuid(),
    title: z.string().trim().min(3).max(200),
    round: z.enum(['SCREENING', 'TECHNICAL', 'HR', 'FINAL']).default('TECHNICAL'),
    provider: z
      .enum(['GOOGLE_MEET', 'ZOOM', 'TEAMS', 'OTHER', 'PHONE', 'IN_PERSON'])
      .default('OTHER'),
    scheduledAt: startSchema,
    timezone: timezoneSchema,
    duration: z.number().int().min(5).max(480),
    meetingUrl: z
      .string()
      .url()
      .max(1000)
      .refine((v) => new URL(v).protocol === 'https:')
      .optional(),
    description: z.string().max(5000).default(''),
    instructions: z.string().max(3000).default(''),
    requiredDocuments: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
    panelIds: z.array(z.string().uuid()).max(12).default([]),
    reminderMinutes: z
      .array(z.union([z.literal(1440), z.literal(60), z.literal(15)]))
      .max(3)
      .default([1440, 60, 15]),
    allowUnknownAvailability: z.boolean().default(false),
    sendCalendarInvites: z.boolean().default(false),
    sendPlatformEmail: z.boolean().default(false),
  })
  .strict()
  .refine(
    (v) => !['ZOOM', 'TEAMS'].includes(v.provider) || Boolean(v.meetingUrl),
    'A manual meeting link is required for this provider.',
  );
export const rescheduleSchema = z
  .object({
    scheduledAt: startSchema,
    timezone: timezoneSchema,
    duration: z.number().int().min(5).max(480),
    reason: z.string().trim().min(5).max(2000),
    revision: z.number().int().positive(),
    allowUnknownAvailability: z.boolean().default(false),
  })
  .strict();
export const ratingSchema = z
  .object({
    key: z.enum(['technical', 'problemSolving', 'experience', 'communication', 'practical']),
    rating: z.number().min(1).max(5).nullable(),
    evidence: z.string().trim().max(3000),
  })
  .strict();
export const feedbackSchema = z
  .object({
    ratings: z
      .array(ratingSchema)
      .length(5)
      .refine((r) => new Set(r.map((v) => v.key)).size === 5),
    observations: z.string().trim().min(5).max(5000),
    clarification: z.string().max(3000).default(''),
    nextStep: z
      .enum(['FURTHER_REVIEW', 'ANOTHER_ROUND', 'DISCUSS_WITH_TEAM', 'NO_RECOMMENDATION'])
      .default('FURTHER_REVIEW'),
  })
  .strict()
  .refine(
    (v) => v.ratings.every((r) => r.rating === null || r.evidence.length >= 5),
    'Supply professional observations for each assessed criterion.',
  );
export const scoreWeights = {
  technical: 30,
  problemSolving: 25,
  experience: 20,
  communication: 10,
  practical: 15,
};
export function calculateScore(
  ratings: z.infer<typeof ratingSchema>[],
  weights: Record<keyof typeof scoreWeights, number> = scoreWeights,
) {
  const assessed = ratings.filter((r) => r.rating !== null);
  const coverage = assessed.reduce((s, r) => s + weights[r.key], 0);
  return {
    coverage,
    score: coverage
      ? Math.round(
          (assessed.reduce((s, r) => s + (r.rating! / 5) * weights[r.key], 0) / coverage) * 10000,
        ) / 100
      : null,
  };
}
