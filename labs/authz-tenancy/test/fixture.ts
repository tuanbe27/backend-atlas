import 'reflect-metadata';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { Lab } from '../src/ports';

class LabPostgres extends PostgreSqlContainer {
  constructor() {
    super('postgres:16-alpine');
    this.withPassword(randomBytes(24).toString('hex'));
    this.withResourcesQuota({ cpu: 1, memory: 0.5 });
    this.hostConfig.PidsLimit = 150;
    this.hostConfig.LogConfig = { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } };
  }
}

export async function database() {
  const container = await new LabPostgres().start();
  const admin = new Pool({ connectionString: container.getConnectionUri() });
  const password = randomBytes(24).toString('hex');
  try {
    await admin.query(readFileSync('migrations/001_tenant.sql', 'utf8'));
    const { rows } = await admin.query("SELECT format('ALTER ROLE atlas_runtime PASSWORD %L', $1::text) AS ddl", [password]);
    await admin.query(rows[0].ddl);
    await admin.query(`
      INSERT INTO orders (shop_id, id, description) VALUES
        ('amber', 'sample', 'Apricot'), ('blue', 'sample', 'Berry'),
        ('amber', 'sale', 'Citrus');
      INSERT INTO profiles VALUES ('amber', 'staff', 'Bee');
    `);
  } catch (error) {
    await container.stop();
    throw error;
  } finally {
    await admin.end();
  }
  // No superuser credentials reach the application. Reuse one physical connection.
  const db = new Pool({
    host: container.getHost(), port: container.getMappedPort(5432), database: container.getDatabase(),
    user: 'atlas_runtime', password, max: 1, connectionTimeoutMillis: 5000,
  });
  return {
    db,
    // The runtime role intentionally cannot SELECT receipts. Read only the
    // synthetic receipt keys from the disposable test database, never via the API.
    async receiptSnapshot() {
      if (!process.env.TRACE_EXPORT_DIR) throw new Error('Trace export disabled');
      const observer = new Client({
        connectionString: container.getConnectionUri(), options: '-c default_transaction_read_only=on',
      });
      await observer.connect();
      try {
        return (await observer.query('SELECT shop_id, event_id FROM receipts ORDER BY shop_id, event_id LIMIT 20')).rows;
      } finally {
        await observer.end();
      }
    },
    async stop() {
      try { await db.end(); } finally { await container.stop(); }
    },
  };
}

export const now = 1_800_000_000;
const issuer = 'https://issuer.example.test';
const audience = 'lab11';
const signer = generateKeyPairSync('rsa', { modulusLength: 2048 });
const alternate = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicKey = { ...signer.publicKey.export({ format: 'jwk' }), kid: 'lab', alg: 'RS256', use: 'sig' };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export function identity(shop: string, role: 'staff' | 'owner' = 'staff', overrides = {}, kid = 'lab', otherSigner = false) {
  const header = encode({ typ: 'JWT', alg: 'RS256', kid });
  const claims = encode({ iss: issuer, aud: audience, exp: now + 60, sub: role, shop, role, ...overrides });
  const data = header + '.' + claims;
  const key = (otherSigner ? alternate : signer).privateKey;
  return data + '.' + sign('RSA-SHA256', Buffer.from(data), key).toString('base64url');
}

export function settings(db: Pool, shop: string): Lab {
  return {
    db,
    clock: () => now,
    trust: {
      issuer, audience, shop,
      async keys() { return Response.json({ keys: [publicKey] }); },
    },
    writeLog: () => {},
    signingKey: randomBytes(32),
    images: {
      async resolve() { return [{ scope: 'public', pin: 'approved-image-server' }]; },
      async read() {
        return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } });
      },
    },
  };
}
