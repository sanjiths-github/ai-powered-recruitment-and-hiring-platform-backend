// 1. Create a missing local database without resetting an existing one.
import 'dotenv/config';
import pg from 'pg';

const url = new URL(process.env.DATABASE_URL ?? '');
const databaseName = url.pathname.slice(1);
if (!['localhost', '127.0.0.1'].includes(url.hostname) || !/^[a-z][a-z0-9_]+$/.test(databaseName)) {
  throw new Error('Database setup is limited to explicitly named localhost databases.');
}
url.pathname = '/postgres';
const connection = new pg.Client({ connectionString: url.toString() });
try {
  await connection.connect();
  const existing = await connection.query('SELECT 1 FROM pg_database WHERE datname = $1', [
    databaseName,
  ]);
  if (!existing.rowCount) await connection.query(`CREATE DATABASE "${databaseName}"`);
  console.log(
    existing.rowCount ? 'Database already exists; no records changed.' : 'Local database created.',
  );
} finally {
  await connection.end();
}
