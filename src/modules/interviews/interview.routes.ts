// Compatibility routes share the advanced scheduler and cannot bypass conflict checks.
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, actor } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { idParam } from '../../utils/http.js';
import { timezoneSchema, startSchema } from './interview.schema.js';
import { legacySchedule, legacyRespond } from './interview-legacy.js';
const schema = z
  .object({
    applicationId: z.string().uuid(),
    title: z.string().min(3).max(200),
    type: z.enum(['PHONE', 'VIDEO', 'IN_PERSON', 'TECHNICAL', 'HR']),
    round: z.enum(['SCREENING', 'TECHNICAL', 'HR', 'FINAL']).default('SCREENING'),
    scheduledAt: startSchema,
    timezone: timezoneSchema,
    duration: z.number().int().min(5).max(480),
    meetingUrl: z
      .string()
      .url()
      .refine((v) => new URL(v).protocol === 'https:')
      .optional(),
    instructions: z.string().max(3000).optional(),
  })
  .strict();
export const interviewRoutes = Router();
interviewRoutes.use(authenticate);
interviewRoutes.post('/', authorize('RECRUITER'), async (req, res) =>
  res
    .status(201)
    .json({ success: true, data: await legacySchedule(actor(req), schema.parse(req.body)) }),
);
interviewRoutes.patch('/:id/respond', authorize('CANDIDATE'), async (req, res) => {
  const input = z
    .object({ status: z.enum(['CONFIRMED', 'RESCHEDULE_REQUESTED']) })
    .strict()
    .parse(req.body);
  res.json({ success: true, data: await legacyRespond(actor(req), idParam(req), input.status) });
});
