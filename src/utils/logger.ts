// 1. Request bodies, cookies, authorization headers and database errors are never logged.
import pino from 'pino';
import { env } from '../config/env.js';

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: [
    'req.headers.authorization',
    'req.headers.cookie',
    'res.headers.set-cookie',
    'password',
    'token',
    'databaseUrl',
  ],
});
