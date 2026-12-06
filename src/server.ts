// 1. Bind locally only after PostgreSQL readiness succeeds.
import http from 'node:http';
import cron from 'node-cron';
import { createApp } from './app.js';
import { database } from './config/database.js';
import { env } from './config/env.js';
import { logger } from './utils/logger.js';
import { initializeSockets } from './sockets/socket-server.js';
import { dispatchOutbox } from './workers/outbox.worker.js';
import { expireJobs } from './workers/maintenance.worker.js';

const server = http.createServer(createApp());
const io = env.SOCKET_ENABLED ? initializeSockets(server) : undefined;
let dispatching = false;
const timer = setInterval(() => {
  if (dispatching) return;
  dispatching = true;
  void dispatchOutbox()
    .catch(() => logger.error('Outbox delivery failed'))
    .finally(() => {
      dispatching = false;
    });
}, 1000);
const expiration = cron.schedule('*/15 * * * *', () => {
  void expireJobs().catch(() => logger.error('Job expiration failed'));
});

async function shutdown(): Promise<void> {
  clearInterval(timer);
  expiration.stop();
  await new Promise<void>((resolve) => {
    if (io) io.close(() => resolve());
    else server.close(() => resolve());
  });
  await database.$disconnect();
}
process.once('SIGINT', () => {
  void shutdown();
});
process.once('SIGTERM', () => {
  void shutdown();
});

try {
  await database.$queryRaw`SELECT 1`;
  server.listen(env.PORT, env.HOST, () =>
    logger.info({ port: env.PORT, host: env.HOST }, 'Recruitment API listening'),
  );
} catch {
  logger.error('PostgreSQL is unavailable; API startup aborted');
  clearInterval(timer);
  expiration.stop();
  await database.$disconnect();
  process.exitCode = 1;
}
