// Compatibility adapters retain the original API while sharing the new conflict and history policy.
import { randomUUID } from 'node:crypto';
import { hash } from '../../utils/crypto.js';
import { scheduleSchema } from './interview.schema.js';
import { scheduleInterview, respondInterview } from './interview.service.js';
import type { Actor } from '../../types/express.js';
export async function legacySchedule(
  current: Actor,
  input: {
    applicationId: string;
    title: string;
    type: string;
    scheduledAt: Date;
    timezone: string;
    duration: number;
    meetingUrl?: string;
    instructions?: string;
    round?: 'SCREENING' | 'TECHNICAL' | 'HR' | 'FINAL';
  },
) {
  const hex = hash(`${current.id}:${input.applicationId}:${input.scheduledAt.toISOString()}`).slice(
    0,
    32,
  );
  const key = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
  return scheduleInterview(
    current,
    scheduleSchema.parse({
      applicationId: input.applicationId,
      creationKey: key || randomUUID(),
      title: input.title,
      round: input.round ?? 'SCREENING',
      provider:
        input.type === 'PHONE' ? 'PHONE' : input.type === 'IN_PERSON' ? 'IN_PERSON' : 'OTHER',
      scheduledAt: input.scheduledAt.toISOString(),
      timezone: input.timezone,
      duration: input.duration,
      meetingUrl: input.meetingUrl,
      instructions: input.instructions,
    }),
  );
}
export async function legacyRespond(
  current: Actor,
  id: string,
  status: 'CONFIRMED' | 'RESCHEDULE_REQUESTED',
) {
  return respondInterview(
    current,
    id,
    status === 'CONFIRMED' ? 'ACCEPTED' : 'RESCHEDULE_REQUESTED',
    '',
  );
}
