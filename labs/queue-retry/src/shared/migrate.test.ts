import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { runMigrations } from './migrate';

describe('migrations', () => {
  let container: StartedPostgreSqlContainer;
  let databaseUrl: string;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    databaseUrl = container.getConnectionUri();

    // Acceptance: running migrate twice must not error.
    await runMigrations(databaseUrl);
    await runMigrations(databaseUrl);
  }, 120000);

  afterAll(async () => {
    await container.stop();
  });

  it('applies each migration exactly once', async () => {
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      const { rows } = await client.query(
        'SELECT version FROM schema_migrations ORDER BY version',
      );
      expect(rows.map((row) => row.version)).toEqual(['001_init.sql']);
    } finally {
      await client.end();
    }
  });

  it('rejects a second effect for the same (run_id, order_id)', async () => {
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      const runId = '00000000-0000-0000-0000-000000000001';
      await client.query(
        "INSERT INTO runs (id, expires_at) VALUES ($1, now() + interval '1 hour')",
        [runId],
      );
      await client.query(
        "INSERT INTO orders (run_id, order_id) VALUES ($1, 'order-1')",
        [runId],
      );
      await client.query(
        "INSERT INTO order_effects (run_id, order_id, job_id) VALUES ($1, 'order-1', 'job-1')",
        [runId],
      );

      await expect(
        client.query(
          "INSERT INTO order_effects (run_id, order_id, job_id) VALUES ($1, 'order-1', 'job-2')",
          [runId],
        ),
      ).rejects.toThrow(/duplicate key value violates unique constraint/);
    } finally {
      await client.end();
    }
  });
});

describe('concurrent migrations', () => {
  let container: StartedPostgreSqlContainer;
  let databaseUrl: string;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    databaseUrl = container.getConnectionUri();
  }, 120000);

  afterAll(async () => {
    await container.stop();
  });

  it('serializes concurrent runs via advisory lock', async () => {
    await Promise.all([runMigrations(databaseUrl), runMigrations(databaseUrl)]);

    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      const { rows } = await client.query(
        'SELECT version FROM schema_migrations ORDER BY version',
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].version).toBe('001_init.sql');
    } finally {
      await client.end();
    }
  }, 120000);
});
