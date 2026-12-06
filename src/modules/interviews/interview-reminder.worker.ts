import { database, transaction } from '../../config/database.js';
import { notify } from '../../infrastructure/queue/events.js';
import { sendInterviewEmail } from '../../infrastructure/email/mail.js';
import { env } from '../../config/env.js';
import { interviewInclude } from './interview.policy.js';

// Revision-bound reminders commit notifications atomically and never revive cancelled schedules.
export async function processInterviewReminders() {
  const pending = await database.interviewReminder.findMany({
    where: { status: 'PENDING', dueAt: { lte: new Date() } },
    take: 50,
    orderBy: { dueAt: 'asc' },
  });
  for (const reminder of pending) {
    const row = await database.interview.findUniqueOrThrow({
      where: { id: reminder.interviewId },
      include: interviewInclude,
    });
    if (
      reminder.revision !== row.revision ||
      (!(reminder.minutes === -1 && row.status === 'CANCELLED') &&
        !['SCHEDULED', 'PROPOSED', 'CONFIRMED', 'IN_PROGRESS', 'RESCHEDULE_REQUESTED'].includes(
          row.status,
        ))
    ) {
      await database.interviewReminder.updateMany({
        where: { id: reminder.id, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      continue;
    }
    if (reminder.minutes === -1) {
      if (
        row.provider === 'GOOGLE_MEET' &&
        !['SYNCED', 'CANCELLED', 'EXTERNALLY_CANCELLED'].includes(row.syncStatus)
      )
        continue;
      const claimed = await database.interviewReminder.updateMany({
        where: { id: reminder.id, status: 'PENDING' },
        data: { status: 'SENDING' },
      });
      if (!claimed.count) continue;
      const user = await database.user.findUnique({ where: { id: reminder.userId } });
      if (!user || user.deletedAt || user.suspendedAt) {
        await database.interviewReminder.update({
          where: { id: reminder.id },
          data: { status: 'CANCELLED' },
        });
        continue;
      }
      try {
        const time = new Intl.DateTimeFormat('en', {
          dateStyle: 'full',
          timeStyle: 'long',
          timeZone: row.timezone,
        }).format(row.scheduledAt);
        await sendInterviewEmail(
          user.email,
          `${row.application.candidate.name}\n${row.application.job.company.name} · ${row.application.job.title}\n${row.title}\nStatus: ${row.status}\nRound: ${row.round}\n${time}\nTimezone: ${row.timezone}\nDuration: ${row.duration} minutes\n${row.status === 'CANCELLED' ? 'This interview has been cancelled.' : (row.meetingUrl ?? row.provider)}\n${row.instructions ?? ''}\n${env.FRONTEND_URL}/job-seeker/interviews`,
        );
        await database.interviewReminder.update({
          where: { id: reminder.id },
          data: {
            status: env.EMAIL_PROVIDER === 'mock' ? 'MOCK_DELIVERED' : 'SMTP_ACCEPTED',
            sentAt: new Date(),
          },
        });
      } catch {
        await database.interviewReminder.update({
          where: { id: reminder.id },
          data: { status: 'FAILED' },
        });
      }
      continue;
    }
    await transaction(async (tx) => {
      const changed = await tx.interviewReminder.updateMany({
        where: { id: reminder.id, status: 'PENDING' },
        data: { status: 'SENT', sentAt: new Date() },
      });
      if (!changed.count) return;
      const fresh = await tx.interview.findUniqueOrThrow({ where: { id: row.id } });
      if (fresh.revision !== reminder.revision || fresh.status === 'CANCELLED') return;
      const user = await tx.user.findUnique({ where: { id: reminder.userId } });
      if (!user || user.deletedAt || user.suspendedAt) return;
      if (user.role === 'RECRUITER') {
        const member = await tx.companyMembership.findFirst({
          where: {
            userId: user.id,
            companyId: row.application.job.companyId,
            active: true,
            removedAt: null,
          },
        });
        if (!member) return;
      }
      await notify(tx, reminder.userId, 'interview:reminder', {
        interviewId: row.id,
        applicationId: row.applicationId,
        minutes: reminder.minutes,
        revision: row.revision,
      });
    });
  }
}
