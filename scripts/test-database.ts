// 1. Tests may migrate only a distinct, explicitly named local test database.
import 'dotenv/config';
import pg from 'pg';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const mode = process.argv[2];
if (!['integration', 'e2e'].includes(mode)) throw new Error('Specify integration or e2e.');
const primary = new URL(process.env.DATABASE_URL ?? '');
const test = new URL(process.env.TEST_DATABASE_URL ?? '');
const databaseName = test.pathname.slice(1);
if (
  test.href === primary.href ||
  test.pathname === primary.pathname ||
  !['localhost', '127.0.0.1'].includes(test.hostname) ||
  !/^remote_saas_test(?:_[a-z0-9]+)?$/.test(databaseName)
) {
  throw new Error(
    'TEST_DATABASE_URL must point to a separate localhost remote_saas_test database.',
  );
}
const control = new URL(test);
control.pathname = '/postgres';
const connection = new pg.Client({ connectionString: control.toString() });
try {
  await connection.connect();
  const existing = await connection.query('SELECT 1 FROM pg_database WHERE datname = $1', [
    databaseName,
  ]);
  if (!existing.rowCount) await connection.query(`CREATE DATABASE "${databaseName}"`);
} finally {
  await connection.end();
}
// A new schema per invocation avoids cross-run interference without deleting old records.
test.searchParams.set('schema', `run_${randomUUID().replaceAll('-', '')}`);
const environment = {
  ...process.env,
  DATABASE_URL: test.href,
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  STORAGE_PATH: './storage/test',
  EMAIL_PROVIDER: 'mock',
};
const migration = spawnSync(
  process.execPath,
  ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
  { env: environment, stdio: 'inherit' },
);
if (migration.status !== 0) process.exit(migration.status ?? 1);
const result = spawnSync(
  process.execPath,
  [
    'node_modules/vitest/vitest.mjs',
    'run',
    `tests/${mode}`,
    '--maxWorkers=1',
    ...process.argv.slice(3),
  ],
  { env: environment, stdio: 'inherit' },
);
process.exitCode = result.status ?? 1;
