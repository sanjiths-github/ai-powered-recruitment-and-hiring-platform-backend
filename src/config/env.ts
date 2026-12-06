// 1. Load local configuration before importing any infrastructure.
import 'dotenv/config';
import { z } from 'zod';

const booleanValue = z.enum(['true', 'false']).transform((value) => value === 'true');

// 2. Fail early on invalid settings; optional services never require credentials.
const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
  MOBILE_ALLOWED_ORIGINS: z.string().default(''),
  MOBILE_BACKEND_URL: z.string().url().optional(),
  API_PREFIX: z.string().startsWith('/').default('/api/v1'),
  GOOGLE_PROJECT_ID: z.string().default(''),
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),
  GOOGLE_REDIRECT_URI: z
    .string()
    .url()
    .default('http://localhost:5000/api/v1/integrations/google/callback'),
  GOOGLE_TOKEN_ENCRYPTION_KEY: z.string().default(''),
  FRONTEND_URL: z.string().url().default('http://localhost:3000'),
  BACKEND_URL: z.string().url().default('http://localhost:5000'),
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ACCESS_EXPIRY_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_EXPIRY_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  AI_ENABLED: booleanValue.default(true),
  OLLAMA_BASE_URL: z.string().url().default('http://localhost:11434'),
  OLLAMA_MODEL: z.string().default('llama3.2:3b'),
  OLLAMA_TASK_MODELS: z
    .string()
    .default('{}')
    .transform((value) =>
      z
        .object({
          extraction: z.string().optional(),
          drafting: z.string().optional(),
          analysis: z.string().optional(),
          interview: z.string().optional(),
        })
        .strict()
        .parse(JSON.parse(value)),
    ),
  OLLAMA_CONTEXT_SIZE: z.coerce.number().int().min(4096).max(32768).default(8192),
  OLLAMA_KEEP_ALIVE: z
    .string()
    .regex(/^\d+[smh]$/)
    .default('3m'),
  AI_CACHE_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  OLLAMA_TIMEOUT_MS: z.coerce.number().int().min(1000).default(180000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  SOCKET_ENABLED: booleanValue.default(true),
  EMAIL_PROVIDER: z.enum(['mock', 'smtp']).default('mock'),
  SMTP_HOST: z.string().default('127.0.0.1'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  EMAIL_FROM: z.string().email().default('noreply@remote-saas.test'),
  STORAGE_PATH: z.string().default('./storage'),
  MAX_RESUME_SIZE_MB: z.coerce.number().positive().max(20).default(5),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(500).default(2000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  MATCH_REQUIRED_WEIGHT: z.coerce.number().positive().max(100).default(40),
  MATCH_PREFERRED_WEIGHT: z.coerce.number().nonnegative().max(100).default(10),
  MATCH_EXPERIENCE_WEIGHT: z.coerce.number().nonnegative().max(100).default(20),
  MATCH_PREFERENCES_WEIGHT: z.coerce.number().nonnegative().max(100).default(10),
  MATCH_SALARY_WEIGHT: z.coerce.number().nonnegative().max(100).default(5),
  MATCH_HIGH_THRESHOLD: z.coerce.number().min(0).max(100).default(90),
  INVITATION_HOURLY_LIMIT: z.coerce.number().int().positive().default(20),
  INVITATION_RESEND_HOURS: z.coerce.number().int().positive().default(24),
});

export const env = environmentSchema.parse(process.env);

if (env.NODE_ENV === 'production' && env.EMAIL_PROVIDER === 'mock') {
  throw new Error('Production requires a configured SMTP service.');
}
