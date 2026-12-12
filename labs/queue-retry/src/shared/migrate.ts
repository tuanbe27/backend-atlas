import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

const MIGRATIONS_DIR = path.resolve(__dirname, '..', '..', 'migrations');

// Single fixed key serializes migrations across concurrently starting processes
// (e.g. API and a manual `npm run migrate` at the same time).
const MIGRATION_LOCK_KEY = 202_612_120_001;

export async function runMigrations(databaseUrl: string): Promise<string[]> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);

      const files = (await fs.readdir(MIGRATIONS_DIR))
        .filter((file) => file.endsWith('.sql'))
        .sort();

      const { rows } = await client.query('SELECT version FROM schema_migrations');
      const applied = new Set(rows.map((row) => row.version));

      const newlyApplied: string[] = [];
      for (const file of files) {
        if (applied.has(file)) continue;

        const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
          await client.query('COMMIT');
          newlyApplied.push(file);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }

      return newlyApplied;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }

  runMigrations(databaseUrl)
    .then((applied) => {
      if (applied.length === 0) {
        console.log('no pending migrations');
      }
      applied.forEach((file) => console.log(`applied ${file}`));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
