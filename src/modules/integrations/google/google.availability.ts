import { TZDate } from '@date-fns/tz';
import { database } from '../../../config/database.js';
import { connectedCalendar } from './google.service.js';
import { assert } from '../../../utils/errors.js';

// Only free/busy ranges leave this module; unrelated event titles and descriptions are not requested.
export const availabilityGateway = {
  async query(
    connectionId: string,
    start: Date,
    end: Date,
    excludeEventId?: string,
    calendarOverride?: string,
  ) {
    const { calendar, connection } = await connectedCalendar(connectionId);
    const calendarId = calendarOverride ?? connection.calendarId;
    if (excludeEventId) {
      const response = await calendar.events.list({
        calendarId,
        timeMin: start.toISOString(),
        timeMax: end.toISOString(),
        singleEvents: true,
        maxResults: 2500,
        fields: 'timeZone,nextPageToken,items(id,start,end,status,transparency)',
      });
      if (response.data.nextPageToken) return { status: 'UNKNOWN' as const, busy: [] };
      const zone = response.data.timeZone ?? 'UTC';
      const instant = (time: { dateTime?: string | null; date?: string | null }) =>
        time.dateTime
          ? new Date(time.dateTime)
          : new TZDate(
              Number(time.date!.slice(0, 4)),
              Number(time.date!.slice(5, 7)) - 1,
              Number(time.date!.slice(8, 10)),
              0,
              0,
              0,
              0,
              zone,
            );
      const busy = (response.data.items ?? [])
        .filter(
          (event) =>
            event.id !== excludeEventId &&
            event.status !== 'cancelled' &&
            event.transparency !== 'transparent' &&
            event.start &&
            event.end,
        )
        .map((event) => ({
          start: instant(event.start!).toISOString(),
          end: instant(event.end!).toISOString(),
        }));
      return { status: busy.length ? ('BUSY' as const) : ('AVAILABLE' as const), busy };
    }
    const result = await calendar.freebusy.query({
      requestBody: {
        timeMin: start.toISOString(),
        timeMax: end.toISOString(),
        items: [{ id: calendarId }],
      },
    });
    const record = result.data.calendars?.[calendarId],
      busy = (record?.busy ?? []).filter((b): b is { start: string; end: string } =>
        Boolean(b.start && b.end),
      );
    return {
      status:
        !record || record.errors?.length
          ? ('UNKNOWN' as const)
          : busy.length
            ? ('BUSY' as const)
            : ('AVAILABLE' as const),
      busy,
    };
  },
};
export async function probeCompanyAvailability(
  companyId: string,
  organizerConnectionId: string,
  panelIds: string[],
  start: Date,
  duration: number,
  excludeEventId?: string,
  calendarOverride?: string,
) {
  const end = new Date(start.getTime() + duration * 60000);
  const organizer = await database.googleOAuthConnection.findUniqueOrThrow({
    where: { id: organizerConnectionId },
  });
  assert(
    organizer.companyId === companyId,
    403,
    'FORBIDDEN',
    'Calendar connection belongs to a different company.',
  );
  const ids = [...new Set(panelIds)].filter((id) => id !== organizer.userId);
  const members = await database.companyMembership.count({
    where: {
      companyId,
      userId: { in: ids },
      active: true,
      removedAt: null,
      user: { deletedAt: null, suspendedAt: null },
    },
  });
  assert(members === ids.length, 422, 'INVALID_PANEL', 'Select only active company panel members.');
  const connections = await database.googleOAuthConnection.findMany({
    where: { companyId, userId: { in: ids }, shareAvailability: true, status: 'CONNECTED' },
  });
  const results: { userId: string; status: string; busy: { start: string; end: string }[] }[] = [];
  await Promise.all(
    [organizer, ...connections].map(async (connection) => {
      try {
        const result = await availabilityGateway.query(
          connection.id,
          start,
          end,
          excludeEventId,
          connection.id === organizer.id ? calendarOverride : undefined,
        );
        results.push({ userId: connection.userId, ...result });
      } catch {
        results.push({ userId: connection.userId, status: 'UNKNOWN', busy: [] });
      }
    }),
  );
  for (const id of ids)
    if (!results.some((r) => r.userId === id))
      results.push({ userId: id, status: 'UNKNOWN', busy: [] });
  return {
    status: results.some((r) => r.status === 'BUSY')
      ? 'BUSY'
      : results.some((r) => r.status === 'UNKNOWN')
        ? 'UNKNOWN'
        : 'AVAILABLE',
    participants: results,
  };
}
