import { probeCompanyAvailability } from '../integrations/google/google.availability.js';
import { database } from '../../config/database.js';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { transaction, type Transaction } from '../../config/database.js';
import { assert } from '../../utils/errors.js';
import type { Actor } from '../../types/express.js';
import { applicationAccess } from '../applications/application.service.js';
import { notify } from '../../infrastructure/queue/events.js';
import { interviewAccess, assertCalendarEditor, interviewInclude } from './interview.policy.js';
import { scheduleSchema, rescheduleSchema } from './interview.schema.js';

const activeStatuses = [
  'PROPOSED',
  'CONFIRMED',
  'SCHEDULED',
  'IN_PROGRESS',
  'RESCHEDULE_REQUESTED',
];
export async function interviewHistory(
  tx: Transaction,
  id: string,
  actorId: string | null,
  action: string,
  data: object = {},
) {
  await tx.interviewHistory.create({
    data: { interviewId: id, actorId, action, data: JSON.parse(JSON.stringify(data)) },
  });
}
export async function notifyInterview(
  tx: Transaction,
  id: string,
  type: string,
  data: object = {},
) {
  const row = await tx.interview.findUniqueOrThrow({ where: { id }, include: interviewInclude });
  const users = new Set([
    row.application.candidateId,
    row.application.job.recruiterId,
    ...row.participants.map((p) => p.userId),
  ]);
  for (const userId of users)
    await notify(tx, userId, type, {
      interviewId: id,
      applicationId: row.applicationId,
      ...JSON.parse(JSON.stringify(data)),
    });
}
// Concurrency-safe conflict reads run inside the same serializable transaction as insertion.
export async function assertNoOverlap(
  tx: Transaction,
  candidateId: string,
  panelIds: string[],
  start: Date,
  duration: number,
  excludeId?: string,
) {
  const end = new Date(start.getTime() + duration * 60_000);
  const ids = await tx.$queryRaw<
    { id: string }[]
  >`SELECT DISTINCT i.id FROM "Interview" i JOIN "Application" a ON a.id=i."applicationId"
    WHERE i.status IN ('PROPOSED','CONFIRMED','SCHEDULED','IN_PROGRESS','RESCHEDULE_REQUESTED')
    AND i."scheduledAt" < (${end.toISOString()}::timestamptz AT TIME ZONE 'UTC')
    AND i."scheduledAt" + i.duration * INTERVAL '1 minute' > (${start.toISOString()}::timestamptz AT TIME ZONE 'UTC')
    AND (${excludeId ?? null}::uuid IS NULL OR i.id <> ${excludeId ?? null}::uuid)
    AND (a."candidateId"=${candidateId}::uuid OR i."organizerId"=ANY(${panelIds}::uuid[]) OR EXISTS(SELECT 1 FROM "InterviewParticipant" p WHERE p."interviewId"=i.id AND p."userId"=ANY(${panelIds}::uuid[])))`;
  assert(
    !ids.length,
    409,
    'INTERVIEW_CONFLICT',
    'A candidate or interviewer already has an overlapping interview. Choose another time.',
  );
}
async function panelAccess(tx: Transaction, companyId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  const rows = await tx.companyMembership.findMany({
    where: {
      companyId,
      userId: { in: unique },
      active: true,
      removedAt: null,
      user: { deletedAt: null, suspendedAt: null },
    },
  });
  assert(
    rows.length === unique.length,
    422,
    'INVALID_PANEL',
    'Assign only active members of this company.',
  );
  return unique;
}
export async function queueCalendar(
  tx: Transaction,
  id: string,
  requestedBy: string,
  action = 'UPSERT',
) {
  const row = await tx.interview.findUniqueOrThrow({ where: { id } });
  if (!row.connectionId) return;
  await tx.calendarSynchronizationTask.upsert({
    where: { interviewId: id },
    create: { interviewId: id, requestedBy, revision: row.revision, action },
    update: {
      requestedBy,
      revision: row.revision,
      action,
      status: 'PENDING',
      availableAt: new Date(),
      attempts: 0,
      lockToken: null,
      lockedUntil: null,
      error: null,
    },
  });
  await tx.interview.update({
    where: { id },
    data: { syncStatus: action === 'CANCEL' ? 'CANCELLATION_PENDING' : 'PENDING', syncError: null },
  });
}
export async function resetReminders(tx: Transaction, id: string) {
  const row = await tx.interview.findUniqueOrThrow({ where: { id }, include: interviewInclude });
  await tx.interviewReminder.updateMany({
    where: { interviewId: id, status: 'PENDING' },
    data: { status: 'CANCELLED' },
  });
  if (!activeStatuses.includes(row.status)) return;
  for (const userId of new Set([
    row.application.candidateId,
    ...row.participants.map((p) => p.userId),
  ]))
    for (const minutes of row.reminderMinutes) {
      const dueAt = new Date(row.scheduledAt.getTime() - minutes * 60000);
      if (dueAt <= new Date()) continue;
      await tx.interviewReminder.upsert({
        where: {
          interviewId_revision_userId_minutes: {
            interviewId: id,
            revision: row.revision,
            userId,
            minutes,
          },
        },
        create: { interviewId: id, revision: row.revision, userId, minutes, dueAt },
        update: { dueAt, status: 'PENDING' },
      });
    }
}
// Preserve the scheduler's branded-email opt-in across revisions without resending on harmless retries.
async function queueRevisionEmail(tx: Transaction, id: string) {
  const row = await tx.interview.findUniqueOrThrow({ where: { id }, include: interviewInclude });
  if (!(await tx.interviewReminder.count({ where: { interviewId: id, minutes: -1 } }))) return;
  await tx.interviewReminder.upsert({
    where: {
      interviewId_revision_userId_minutes: {
        interviewId: id,
        revision: row.revision,
        userId: row.application.candidateId,
        minutes: -1,
      },
    },
    create: {
      interviewId: id,
      revision: row.revision,
      userId: row.application.candidateId,
      minutes: -1,
      dueAt: new Date(),
    },
    update: {},
  });
}
export async function scheduleInterview(current: Actor, input: z.infer<typeof scheduleSchema>) {
  const retry = await database.interview.findUnique({ where: { creationKey: input.creationKey } });
  if (retry) {
    await interviewAccess(current, retry.id, 'manage');
    assert(
      retry.applicationId === input.applicationId,
      409,
      'IDEMPOTENCY_CONFLICT',
      'This scheduling key belongs to another application.',
    );
    return retry;
  }
  if (input.provider === 'GOOGLE_MEET' || input.sendCalendarInvites) {
    const application = await applicationAccess(current, input.applicationId, true);
    const connection = await database.googleOAuthConnection.findUnique({
      where: { userId_companyId: { userId: current.id, companyId: application.job.companyId } },
    });
    assert(
      connection?.status === 'CONNECTED',
      409,
      'GOOGLE_RECONNECT_REQUIRED',
      'Connect your Google Calendar first.',
    );
    const availability = await probeCompanyAvailability(
      application.job.companyId,
      connection.id,
      input.panelIds,
      input.scheduledAt,
      input.duration,
    );
    assert(
      availability.status !== 'BUSY',
      409,
      'GOOGLE_CALENDAR_CONFLICT',
      'A connected organizer or authorized panel calendar is busy. Choose another time.',
    );
    assert(
      availability.status !== 'UNKNOWN' || input.allowUnknownAvailability,
      409,
      'GOOGLE_AVAILABILITY_UNKNOWN',
      'Some calendar availability is unknown. Review availability and explicitly allow unknown calendars if you want to continue.',
    );
  }
  return transaction(async (tx) => {
    const previous = await tx.interview.findUnique({ where: { creationKey: input.creationKey } });
    if (previous) {
      await interviewAccess(current, previous.id, 'manage', tx);
      assert(
        previous.applicationId === input.applicationId,
        409,
        'IDEMPOTENCY_CONFLICT',
        'This scheduling key belongs to another application.',
      );
      return previous;
    }
    const application = await applicationAccess(current, input.applicationId, true, tx);
    assert(
      ['SHORTLISTED', 'INTERVIEW_SCHEDULED'].includes(application.status),
      409,
      'INVALID_STATE',
      'Shortlist the applicant before scheduling.',
    );
    const panelIds = await panelAccess(tx, application.job.companyId, [
      current.id,
      ...input.panelIds,
    ]);
    await assertNoOverlap(tx, application.candidateId, panelIds, input.scheduledAt, input.duration);
    const connection =
      input.provider === 'GOOGLE_MEET' || input.sendCalendarInvites
        ? await tx.googleOAuthConnection.findUnique({
            where: {
              userId_companyId: { userId: current.id, companyId: application.job.companyId },
            },
          })
        : null;
    assert(
      !(input.provider === 'GOOGLE_MEET' || input.sendCalendarInvites) ||
        connection?.status === 'CONNECTED',
      409,
      'GOOGLE_RECONNECT_REQUIRED',
      'Connect your Google Calendar before generating a Meet link or sending calendar invitations.',
    );
    const {
      panelIds: _panel,
      sendPlatformEmail: _email,
      allowUnknownAvailability: _unknown,
      ...fields
    } = input;
    const row = await tx.interview.create({
      data: {
        ...fields,
        companyId: application.job.companyId,
        scheduledById: current.id,
        organizerId: current.id,
        type:
          input.provider === 'PHONE'
            ? 'PHONE'
            : input.provider === 'IN_PERSON'
              ? 'IN_PERSON'
              : 'VIDEO',
        status: 'SCHEDULED',
        connectionId: connection?.id,
        calendarId: connection?.calendarId,
        googleEventId: connection ? randomUUID().replaceAll('-', '') : null,
        conferenceRequestId: connection ? randomUUID() : null,
        meetingUrl: input.provider === 'GOOGLE_MEET' ? null : input.meetingUrl,
        participants: {
          create: panelIds.map((userId) => ({
            userId,
            role: userId === current.id ? 'ORGANIZER' : 'INTERVIEWER',
          })),
        },
      },
    });
    await tx.application.update({
      where: { id: application.id },
      data: {
        status: 'INTERVIEW_SCHEDULED',
        history: { create: { status: 'INTERVIEW_SCHEDULED', actorId: current.id } },
      },
    });
    await tx.interviewScheduleRevision.create({
      data: {
        interviewId: row.id,
        revision: 1,
        actorId: current.id,
        scheduledAt: row.scheduledAt,
        duration: row.duration,
        timezone: row.timezone,
        reason: 'Initial scheduling',
      },
    });
    await interviewHistory(tx, row.id, current.id, 'SCHEDULED', {
      provider: row.provider,
      sendPlatformEmail: input.sendPlatformEmail,
    });
    await resetReminders(tx, row.id);
    await queueCalendar(tx, row.id, current.id);
    if (input.sendPlatformEmail)
      await tx.interviewReminder.create({
        data: {
          interviewId: row.id,
          revision: row.revision,
          userId: application.candidateId,
          minutes: -1,
          dueAt: new Date(),
        },
      });
    await notifyInterview(tx, row.id, 'interview:scheduled');
    for (const userId of panelIds)
      if (userId !== current.id)
        await notify(tx, userId, 'interview:panel-assigned', {
          interviewId: row.id,
          applicationId: application.id,
        });
    await tx.auditLog.create({
      data: { actorId: current.id, action: 'INTERVIEW_SCHEDULED', resourceId: row.id },
    });
    return row;
  });
}
export async function rescheduleInterview(
  current: Actor,
  id: string,
  input: z.infer<typeof rescheduleSchema>,
) {
  // Probe the event's original calendar, excluding this event from conflict detection.
  const existing = await interviewAccess(current, id, 'manage');
  await assertCalendarEditor(current, existing);
  assert(
    existing.revision === input.revision,
    409,
    'STALE_INTERVIEW',
    'Refresh the changed interview before rescheduling.',
  );
  if (existing.connectionId) {
    const availability = await probeCompanyAvailability(
      existing.application.job.companyId,
      existing.connectionId,
      existing.participants.map((p) => p.userId),
      input.scheduledAt,
      input.duration,
      existing.googleEventId ?? undefined,
      existing.calendarId ?? undefined,
    );
    assert(
      availability.status !== 'BUSY',
      409,
      'GOOGLE_CALENDAR_CONFLICT',
      'A connected organizer or authorized panel calendar is busy. Choose another time.',
    );
    assert(
      availability.status !== 'UNKNOWN' || input.allowUnknownAvailability,
      409,
      'GOOGLE_AVAILABILITY_UNKNOWN',
      'Some calendar availability is unknown. Review availability and explicitly allow unknown calendars to continue.',
    );
  }
  return transaction(async (tx) => {
    const row = await interviewAccess(current, id, 'manage', tx);
    await assertCalendarEditor(current, row, tx);
    assert(
      activeStatuses.includes(row.status) && row.revision === input.revision,
      409,
      'STALE_INTERVIEW',
      'The interview changed or cannot be rescheduled. Refresh and try again.',
    );
    await assertNoOverlap(
      tx,
      row.application.candidateId,
      row.participants.map((p) => p.userId),
      input.scheduledAt,
      input.duration,
      id,
    );
    const updated = await tx.interview.update({
      where: { id },
      data: {
        scheduledAt: input.scheduledAt,
        duration: input.duration,
        timezone: input.timezone,
        revision: { increment: 1 },
        status: 'SCHEDULED',
        candidateResponse: 'AWAITING',
        candidateRespondedAt: null,
      },
    });
    await tx.interviewScheduleRevision.create({
      data: {
        interviewId: id,
        revision: updated.revision,
        actorId: current.id,
        previousStart: row.scheduledAt,
        scheduledAt: updated.scheduledAt,
        duration: updated.duration,
        timezone: updated.timezone,
        reason: input.reason,
      },
    });
    await resetReminders(tx, id);
    await queueCalendar(tx, id, current.id);
    await queueRevisionEmail(tx, id);
    await interviewHistory(tx, id, current.id, 'RESCHEDULED', {
      reason: input.reason,
      previousStart: row.scheduledAt,
      scheduledAt: updated.scheduledAt,
    });
    await notifyInterview(tx, id, 'interview:rescheduled');
    return updated;
  });
}
export async function transitionInterview(
  current: Actor,
  id: string,
  action: 'cancel' | 'start' | 'complete' | 'no-show',
  reason: string,
  revision: number,
) {
  return transaction(async (tx) => {
    const row = await interviewAccess(current, id, 'manage', tx);
    assert(
      row.revision === revision,
      409,
      'STALE_INTERVIEW',
      'Refresh the changed interview before continuing.',
    );
    const status = {
      cancel: 'CANCELLED',
      start: 'IN_PROGRESS',
      complete: 'COMPLETED',
      'no-show': 'NO_SHOW',
    }[action];
    assert(
      action === 'complete' ? row.status === 'IN_PROGRESS' : activeStatuses.includes(row.status),
      409,
      'INVALID_STATE',
      'This interview cannot make that transition.',
    );
    if (action === 'cancel') await assertCalendarEditor(current, row, tx);
    if (action === 'start' || action === 'no-show')
      assert(
        row.scheduledAt.getTime() <= Date.now() + 15 * 60000,
        409,
        'TOO_EARLY',
        'The interview is not due to start yet.',
      );
    const updated = await tx.interview.update({
      where: { id },
      data: { status, revision: { increment: 1 } },
    });
    await resetReminders(tx, id);
    if (action === 'cancel') {
      await queueCalendar(tx, id, current.id, 'CANCEL');
      await queueRevisionEmail(tx, id);
    }
    await interviewHistory(tx, id, current.id, status, { reason });
    await notifyInterview(
      tx,
      id,
      `interview:${action === 'cancel' ? 'cancelled' : status.toLowerCase()}`,
      { reason },
    );
    return updated;
  });
}
export async function respondInterview(
  current: Actor,
  id: string,
  response: 'ACCEPTED' | 'DECLINED' | 'RESCHEDULE_REQUESTED',
  reason: string,
) {
  return transaction(async (tx) => {
    const row = await interviewAccess(current, id, 'view', tx);
    assert(
      current.role === 'CANDIDATE' && row.application.candidateId === current.id,
      403,
      'FORBIDDEN',
      'Candidate account required.',
    );
    assert(
      activeStatuses.includes(row.status) && row.scheduledAt > new Date(),
      409,
      'INTERVIEW_UNAVAILABLE',
      'This interview is no longer open for a response.',
    );
    const updated = await tx.interview.update({
      where: { id },
      data: { candidateResponse: response, candidateRespondedAt: new Date() },
    });
    await interviewHistory(tx, id, current.id, 'CANDIDATE_RESPONDED', { response, reason });
    await notifyInterview(tx, id, 'interview:responded', { response });
    return updated;
  });
}
export async function assignPanel(current: Actor, id: string, ids: string[], revision: number) {
  return transaction(async (tx) => {
    const row = await interviewAccess(current, id, 'manage', tx);
    await assertCalendarEditor(current, row, tx);
    assert(
      activeStatuses.includes(row.status) && row.revision === revision,
      409,
      'STALE_INTERVIEW',
      'Refresh the interview before changing its panel.',
    );
    const panel = await panelAccess(tx, row.application.job.companyId, [
      row.organizerId ?? current.id,
      ...ids,
    ]);
    await assertNoOverlap(
      tx,
      row.application.candidateId,
      panel,
      row.scheduledAt,
      row.duration,
      id,
    );
    await tx.interviewParticipant.deleteMany({ where: { interviewId: id } });
    await tx.interviewParticipant.createMany({
      data: panel.map((userId) => ({
        interviewId: id,
        userId,
        role: userId === row.organizerId ? 'ORGANIZER' : 'INTERVIEWER',
      })),
    });
    await tx.interview.update({ where: { id }, data: { revision: { increment: 1 } } });
    await resetReminders(tx, id);
    await queueCalendar(tx, id, current.id);
    await interviewHistory(tx, id, current.id, 'PANEL_UPDATED', { panelIds: panel });
    for (const userId of panel)
      await notify(tx, userId, 'interview:panel-assigned', {
        interviewId: id,
        applicationId: row.applicationId,
      });
    return { saved: true };
  });
}
