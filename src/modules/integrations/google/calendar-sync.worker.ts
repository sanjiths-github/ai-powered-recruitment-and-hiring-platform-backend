import { randomUUID } from 'node:crypto';
import type { calendar_v3 } from 'googleapis/build/src/apis/calendar/v3.js';
import { database, transaction } from '../../../config/database.js';
import { assert, AppError } from '../../../utils/errors.js';
import { connectedCalendar } from './google.service.js';
import { notifyInterview, interviewHistory } from '../../interviews/interview.service.js';
import { interviewInclude } from '../../interviews/interview.policy.js';

export const calendarGateway = {
  async get(connectionId: string, calendarId: string, eventId: string) {
    const { calendar } = await connectedCalendar(connectionId);
    try {
      return (await calendar.events.get({ calendarId, eventId })).data;
    } catch (error) {
      if ((error as { code?: number }).code === 404) return null;
      throw error;
    }
  },
  async insert(
    connectionId: string,
    calendarId: string,
    body: calendar_v3.Schema$Event,
    send: boolean,
  ) {
    const { calendar } = await connectedCalendar(connectionId);
    try {
      return (
        await calendar.events.insert({
          calendarId,
          requestBody: body,
          conferenceDataVersion: 1,
          sendUpdates: send ? 'all' : 'none',
        })
      ).data;
    } catch (error) {
      if ((error as { code?: number }).code === 409)
        return this.get(connectionId, calendarId, body.id!);
      throw error;
    }
  },
  async patch(
    connectionId: string,
    calendarId: string,
    eventId: string,
    body: calendar_v3.Schema$Event,
    send: boolean,
    etag?: string | null,
  ) {
    const { calendar } = await connectedCalendar(connectionId);
    return (
      await calendar.events.patch(
        {
          calendarId,
          eventId,
          conferenceDataVersion: 1,
          sendUpdates: send ? 'all' : 'none',
          requestBody: body,
        },
        etag ? { headers: { 'If-Match': etag } } : {},
      )
    ).data;
  },
  async cancel(connectionId: string, calendarId: string, eventId: string, send: boolean) {
    const { calendar } = await connectedCalendar(connectionId);
    try {
      await calendar.events.delete({ calendarId, eventId, sendUpdates: send ? 'all' : 'none' });
    } catch (error) {
      if (![404, 410].includes((error as { code: number }).code)) throw error;
    }
  },
};

// A durable task uses stable provider IDs, version fences and current organizer authorization.
export async function processOneCalendarTask() {
  const token = randomUUID();
  const task = await transaction(async (tx) => {
    const row = await tx.calendarSynchronizationTask.findFirst({
      where: {
        availableAt: { lte: new Date() },
        OR: [{ status: 'PENDING' }, { status: 'RUNNING', lockedUntil: { lt: new Date() } }],
      },
      orderBy: { availableAt: 'asc' },
    });
    if (!row) return null;
    return tx.calendarSynchronizationTask.update({
      where: { interviewId: row.interviewId },
      data: {
        status: 'RUNNING',
        lockToken: token,
        lockedUntil: new Date(Date.now() + 120000),
        attempts: { increment: 1 },
      },
    });
  });
  if (!task) return false;
  try {
    const row = await database.interview.findUniqueOrThrow({
      where: { id: task.interviewId },
      include: interviewInclude,
    });
    assert(
      row.revision === task.revision && row.connectionId && row.calendarId && row.googleEventId,
      409,
      'CALENDAR_REVISION_CHANGED',
      'Interview schedule changed; synchronize the latest revision.',
    );
    const connection = await database.googleOAuthConnection.findUniqueOrThrow({
      where: { id: row.connectionId },
    });
    const actor = await database.companyMembership.findFirst({
      where: {
        userId: task.requestedBy,
        companyId: row.application.job.companyId,
        active: true,
        removedAt: null,
        user: { deletedAt: null, suspendedAt: null },
      },
    });
    assert(
      actor &&
        (task.requestedBy === connection.userId ||
          (connection.delegateManagers && ['OWNER', 'HIRING_MANAGER'].includes(actor.role))),
      403,
      'CALENDAR_ORGANIZER_REQUIRED',
      'Calendar changes require the active organizer or explicitly delegated company manager.',
    );
    // Recheck connection ownership even when an adapter is supplied by an isolated test.
    const organizer = await database.companyMembership.findFirst({
      where: {
        userId: connection.userId,
        companyId: connection.companyId,
        active: true,
        removedAt: null,
        user: { deletedAt: null, suspendedAt: null },
      },
    });
    assert(
      organizer && connection.status === 'CONNECTED',
      409,
      'GOOGLE_RECONNECT_REQUIRED',
      'The organizer must reconnect an active Google Calendar account.',
    );
    if (task.action === 'CANCEL') {
      await calendarGateway.cancel(
        connection.id,
        row.calendarId,
        row.googleEventId,
        row.sendCalendarInvites,
      );
      await finish({
        syncStatus: 'CANCELLED',
        calendarNotificationStatus: row.sendCalendarInvites
          ? 'CANCELLATION_REQUESTED'
          : 'NOT_REQUESTED',
      });
      return true;
    }
    let event = await calendarGateway.get(connection.id, row.calendarId, row.googleEventId);
    if (task.action === 'RECONCILE') {
      assert(
        event,
        409,
        'GOOGLE_EVENT_MISSING',
        'The external event is unavailable. Review the interview and synchronize it manually.',
      );
    } else {
      const panel = await database.user.findMany({
        where: {
          id: { in: row.participants.map((p) => p.userId) },
          deletedAt: null,
          suspendedAt: null,
        },
        select: { email: true },
      });
      const description = [
        row.application.job.company.name,
        row.application.job.title,
        `Round: ${row.round}`,
        row.description,
        row.instructions,
        `Timezone: ${row.timezone}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      const body: calendar_v3.Schema$Event = {
        summary: row.title,
        description,
        start: { dateTime: row.scheduledAt.toISOString(), timeZone: row.timezone },
        end: {
          dateTime: new Date(row.scheduledAt.getTime() + row.duration * 60000).toISOString(),
          timeZone: row.timezone,
        },
        attendees: [
          ...new Set([row.application.candidate.email, ...panel.map((p) => p.email)]),
        ].map((email) => ({ email })),
        guestsCanInviteOthers: false,
        guestsCanModify: false,
        guestsCanSeeOtherGuests: false,
        reminders: { useDefault: false },
        extendedProperties: {
          private: { recruitmentInterviewId: row.id, recruitmentRevision: String(row.revision) },
        },
      };
      if (!event) {
        if (row.provider === 'GOOGLE_MEET')
          body.conferenceData = {
            createRequest: {
              requestId: row.conferenceRequestId!,
              conferenceSolutionKey: { type: 'hangoutsMeet' },
            },
          };
        event = await calendarGateway.insert(
          connection.id,
          row.calendarId,
          { ...body, id: row.googleEventId },
          row.sendCalendarInvites,
        );
      } else {
        assert(
          event.extendedProperties?.private?.recruitmentInterviewId === row.id,
          409,
          'GOOGLE_EVENT_MISMATCH',
          'The calendar event identity does not match this interview.',
        );
        if (Number(event.extendedProperties?.private?.recruitmentRevision ?? 0) < row.revision)
          event = await calendarGateway.patch(
            connection.id,
            row.calendarId,
            row.googleEventId,
            body,
            row.sendCalendarInvites,
            event.etag,
          );
      }
    }
    assert(event, 502, 'GOOGLE_EVENT_MISSING', 'Google did not return a calendar event.');
    const conferenceStatus = event.conferenceData?.createRequest?.status?.statusCode;
    assert(
      conferenceStatus !== 'failure',
      422,
      'MEET_UNAVAILABLE',
      'The selected calendar could not create a Google Meet conference. Choose a supported calendar or a manual meeting provider.',
    );
    const meet =
      event.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ??
      event.hangoutLink;
    if (row.provider === 'GOOGLE_MEET' && !meet && event.status !== 'cancelled') {
      assert(
        task.attempts < 6,
        502,
        'MEET_PENDING',
        'Google Meet is still pending. Retry calendar synchronization.',
      );
      await database.calendarSynchronizationTask.updateMany({
        where: { interviewId: row.id, lockToken: token, revision: task.revision },
        data: {
          status: 'PENDING',
          availableAt: new Date(Date.now() + 5000 * task.attempts),
          lockedUntil: null,
          lockToken: null,
        },
      });
      return true;
    }
    const candidate = event.attendees?.find(
      (a) => a.email?.toLowerCase() === row.application.candidate.email.toLowerCase(),
    );
    const externalResponse = candidate?.responseStatus ?? 'needsAction';
    await finish(
      {
        syncStatus: event.status === 'cancelled' ? 'EXTERNALLY_CANCELLED' : 'SYNCED',
        meetingUrl: row.provider === 'GOOGLE_MEET' ? (meet ?? null) : row.meetingUrl,
        googleEventUrl: event.htmlLink ?? null,
        eventEtag: event.etag ?? null,
        externalResponse,
        calendarNotificationStatus: row.sendCalendarInvites ? 'REQUESTED' : 'NOT_REQUESTED',
      },
      externalResponse,
      event.updated ?? undefined,
    );
  } catch (error) {
    const code = error instanceof AppError ? error.code : 'GOOGLE_SYNC_FAILED';
    const message =
      error instanceof AppError
        ? error.message
        : 'Google Calendar synchronization failed. Check connection permissions and retry.';
    const retry = !(error instanceof AppError) && task.attempts < 4;
    await transaction(async (tx) => {
      const changed = await tx.calendarSynchronizationTask.updateMany({
        where: { interviewId: task.interviewId, lockToken: token, revision: task.revision },
        data: {
          status: retry ? 'PENDING' : 'FAILED',
          error: code,
          availableAt: new Date(Date.now() + Math.min(60000, 5000 * 2 ** task.attempts)),
          lockedUntil: null,
          lockToken: null,
        },
      });
      if (!changed.count) return;
      await tx.interview.update({
        where: { id: task.interviewId },
        data: {
          syncStatus:
            code.includes('RECONNECT') || code.includes('ORGANIZER')
              ? 'RECONNECTION_REQUIRED'
              : 'FAILED',
          syncError: message,
        },
      });
      if (!retry) {
        await interviewHistory(tx, task.interviewId, null, 'CALENDAR_SYNC_FAILED', { code });
        await notifyInterview(tx, task.interviewId, 'interview:sync-failed', { code });
      }
    });
  }
  return true;
  async function finish(data: object, externalResponse?: string, externalUpdated?: string) {
    await transaction(async (tx) => {
      const changed = await tx.calendarSynchronizationTask.updateMany({
        where: { interviewId: task!.interviewId, lockToken: token, revision: task!.revision },
        data: { status: 'COMPLETED', lockedUntil: null, lockToken: null, error: null },
      });
      if (!changed.count) return;
      const fresh = await tx.interview.findUniqueOrThrow({ where: { id: task!.interviewId } });
      if (fresh.revision !== task!.revision) return;
      const externallyCancelled =
        (data as { syncStatus?: string }).syncStatus === 'EXTERNALLY_CANCELLED';
      const importedResponse =
        fresh.candidateRespondedAt === null &&
        externalUpdated &&
        new Date(externalUpdated) >= fresh.createdAt &&
        ['accepted', 'declined', 'tentative'].includes(externalResponse ?? '')
          ? {
              candidateResponse:
                externalResponse === 'accepted'
                  ? 'ACCEPTED'
                  : externalResponse === 'declined'
                    ? 'DECLINED'
                    : 'AWAITING',
            }
          : {};
      await tx.interview.update({
        where: { id: fresh.id },
        data: {
          ...data,
          ...importedResponse,
          ...(externallyCancelled ? { status: 'CANCELLED', revision: { increment: 1 } } : {}),
          lastSyncedAt: new Date(),
          syncError: null,
        },
      });
      if (externallyCancelled) {
        await tx.interviewReminder.updateMany({
          where: { interviewId: fresh.id, status: 'PENDING' },
          data: { status: 'CANCELLED' },
        });
        await interviewHistory(tx, fresh.id, null, 'EXTERNALLY_CANCELLED');
        await notifyInterview(tx, fresh.id, 'interview:cancelled', { source: 'GOOGLE_CALENDAR' });
      }
      if (fresh.connectionId)
        await tx.googleOAuthConnection.update({
          where: { id: fresh.connectionId },
          data: { lastSyncedAt: new Date() },
        });
      await interviewHistory(
        tx,
        fresh.id,
        null,
        task!.action === 'RECONCILE' ? 'CALENDAR_RECONCILED' : 'CALENDAR_SYNCED',
      );
      await notifyInterview(tx, fresh.id, 'interview:sync-updated');
    });
  }
}

export async function reconcileCalendars() {
  const rows = await database.interview.findMany({
    where: {
      syncStatus: 'SYNCED',
      status: { in: ['SCHEDULED', 'PROPOSED', 'CONFIRMED', 'IN_PROGRESS'] },
      scheduledAt: { gte: new Date(Date.now() - 86400000) },
      lastSyncedAt: { lt: new Date(Date.now() - 10 * 60000) },
      connectionId: { not: null },
    },
    take: 25,
  });
  for (const row of rows)
    if (row.organizerId)
      await database.calendarSynchronizationTask.upsert({
        where: { interviewId: row.id },
        create: {
          interviewId: row.id,
          requestedBy: row.organizerId,
          revision: row.revision,
          action: 'RECONCILE',
        },
        update: {
          status: 'PENDING',
          action: 'RECONCILE',
          requestedBy: row.organizerId,
          revision: row.revision,
          availableAt: new Date(),
          attempts: 0,
          lockToken: null,
          lockedUntil: null,
        },
      });
}
