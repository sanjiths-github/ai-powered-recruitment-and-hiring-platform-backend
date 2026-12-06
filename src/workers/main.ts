// 1. The separate AI worker keeps inference latency away from HTTP and Socket.IO.
import cron from 'node-cron';
import {
  processOneCalendarTask,
  reconcileCalendars,
} from '../modules/integrations/google/calendar-sync.worker.js';
import { processInterviewReminders } from '../modules/interviews/interview-reminder.worker.js';
import { database } from '../config/database.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { processOneAiTask } from './ai.worker.js';
import { processOneMatchingTask } from './job-matching.worker.js';
import { processOneInvitationEmail } from './invitation-email.worker.js';
import { expireJobs, cleanupExpiredCredentials } from './maintenance.worker.js';
import { sendSavedSearchAlerts } from './job-alert.worker.js';

let stopping = false;
process.on('SIGINT', () => {
  stopping = true;
});
process.on('SIGTERM', () => {
  stopping = true;
});
const jobs = [
  cron.schedule('*/10 * * * *', () => {
    void reconcileCalendars().catch(() => logger.error('Calendar reconciliation failed'));
  }),
  cron.schedule('*/15 * * * *', () => {
    void expireJobs().catch(() => logger.error('Expiration task failed'));
  }),
  cron.schedule('0 2 * * *', () => {
    void cleanupExpiredCredentials().catch(() => logger.error('Credential cleanup failed'));
  }),
  cron.schedule('0 * * * *', () => {
    void sendSavedSearchAlerts().catch(() => logger.error('Saved-search alerts failed'));
  }),
];

async function main(): Promise<void> {
  await database.$queryRaw`SELECT 1`;
  await expireJobs();
  logger.info('Background worker started');
  const calendarLoop = (async () => {
    while (!stopping) {
      try {
        await processOneCalendarTask();
        await processInterviewReminders();
      } catch {
        logger.error('Interview background work failed');
      }
      if (!stopping) await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  })();
  while (!stopping) {
    try {
      await processOneMatchingTask();
      await processOneAiTask();
      await processOneInvitationEmail();
    } catch {
      logger.error('Worker polling failed; will retry');
    }
    if (!stopping) await new Promise((resolve) => setTimeout(resolve, env.WORKER_POLL_INTERVAL_MS));
  }
  await calendarLoop;
  for (const job of jobs) job.stop();
  await database.$disconnect();
}
main().catch(async () => {
  logger.error('Worker startup failed');
  stopping = true;
  for (const job of jobs) job.stop();
  await database.$disconnect();
  process.exitCode = 1;
});
