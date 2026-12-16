import 'reflect-metadata';
import { Body, Controller, Get, Header, HttpCode, HttpException, Module, Post, Query } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { pbkdf2Sync, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Redis from 'ioredis';
import { Pool } from 'pg';

type Schedule = { type: 'schedule'; slot: string; at: number; hold: boolean };
type Release = { type: 'release'; gate: string };
type Reply = { type: string; slot?: string; gate?: string; state?: string; port?: number; error?: string };
const inBeforeProfile = process.env.LAB18_FIXTURE_BEFORE === '1';
const id = process.env.LAB18_INSTANCE ?? 'standalone';
const redis = new Redis(process.env.LAB18_REDIS!, { enableOfflineQueue: false, lazyConnect: true });
const pg = new Pool({ connectionString: process.env.LAB18_PG, max: 2, connectionTimeoutMillis: 800, application_name: 'scale-' + id });
// S8 queues every request behind one advisory lock, so callers must wait for a connection instead of failing fast.
const gatePg = new Pool({ connectionString: process.env.LAB18_PG, max: 2, connectionTimeoutMillis: 30000, application_name: 'scale-gate-' + id });
const healthDB = new Pool({ connectionString: process.env.LAB18_HEALTH_PG ?? process.env.LAB18_PG, max: 1, connectionTimeoutMillis: 500 });
const privateRoot = process.env.LAB18_PRIVATE_ROOT!;
const sharedRoot = process.env.LAB18_SHARED_ROOT!;
const send = (message: Reply) => process.send?.(message);
let draining = false;

pg.on('error', () => { /* idle clients cannot service new requests after disconnect */ });
healthDB.on('error', () => { /* readiness probes report dependency failure */ });
redis.on('error', () => { /* executable fixture failures surface via requests */ });

const gates = new Map<string, () => void>();
function holdUntilReleased(gate: string) {
  return new Promise<void>(resolve => gates.set(gate, () => { gates.delete(gate); resolve(); }));
}

const ATOMIC_QUOTA = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return count
`;
const maintenance = async ({ slot, at, hold }: Schedule) => {
  await delay(Math.max(0, at - Date.now()));
  const lockKey = 'lab18:scheduled:' + slot;
  if (!inBeforeProfile && (await redis.set(lockKey, id, 'PX', 1200, 'NX')) !== 'OK') {
    send({ type: 'cron', slot, state: 'contended' });
    return;
  }
  if (hold) {
    const release = holdUntilReleased(slot);
    send({ type: 'cron', slot, state: 'acquired' });
    await release;
  }
  const result = inBeforeProfile
    ? await pg.query('INSERT INTO lab18_reports_before(slot, instance) VALUES($1, $2)', [slot, id])
    : await pg.query('INSERT INTO lab18_reports(slot, instance) VALUES($1, $2) ON CONFLICT(slot) DO NOTHING', [slot, id]);
  // Let the lease expire instead of deleting an expired lock that may belong to a successor.
  send({ type: 'cron', slot, state: result.rowCount === 1 ? 'inserted' : 'already-present' });
};

@Controller()
class LabController {
  private readonly sessions = new Set<string>();
  private readonly localPrices = new Map<string, { price: number; expires: number }>();
  private localQuota = { count: 0, resetAt: 0 };

  @Get('live')
  live() { return { id }; }

  @Get('ready')
  async ready() {
    if (draining) throw new HttpException('draining', 503);
    await this.dependency();
    return { id };
  }

  @Get('db-work')
  async dependency() {
    try { await healthDB.query('SELECT 1'); } catch { throw new HttpException('database unavailable', 503); }
    return { id };
  }

  @Post('session')
  @HttpCode(200)
  async login() {
    const ticket = randomUUID();
    if (inBeforeProfile) this.sessions.add(ticket);
    else await redis.set('lab18:session:' + ticket, 'fixture-user', 'EX', 30);
    return { id, ticket };
  }

  @Get('session')
  async session(@Query('ticket') ticket: string) {
    const exists = inBeforeProfile ? this.sessions.has(ticket) : !!(await redis.get('lab18:session:' + ticket));
    if (!exists) throw new HttpException('fixture session absent', 401);
    return { id };
  }

  @Get('quota')
  async quota() {
    // Before profile: a fixed window kept in this process only, so each instance grants its own 10.
    if (inBeforeProfile) {
      const now = Date.now();
      if (now >= this.localQuota.resetAt) this.localQuota = { count: 0, resetAt: now + 3000 };
      const local = ++this.localQuota.count;
      if (local > 10) throw new HttpException('local quota exceeded', 429);
      return { id, count: local };
    }
    const count = Number(await redis.eval(ATOMIC_QUOTA, 1, 'lab18:quota', '3000'));
    if (count > 10) throw new HttpException('shared quota exceeded', 429);
    return { id, count };
  }

  @Post('prices')
  @HttpCode(200)
  async updatePrice(@Body() data: { sku: string; price: number }) {
    await pg.query('INSERT INTO lab18_prices(sku, price) VALUES ($1, $2) ON CONFLICT (sku) DO UPDATE SET price = excluded.price', [data.sku, data.price]);
    if (!inBeforeProfile) await redis.del('lab18:price:' + data.sku);
    else this.localPrices.delete(data.sku);
    return { id };
  }

  @Get('prices')
  async price(@Query('sku') sku: string) {
    if (inBeforeProfile) {
      const local = this.localPrices.get(sku);
      if (local && local.expires > Date.now()) return { id, price: local.price };
    } else {
      const value = await redis.get('lab18:price:' + sku);
      if (value !== null) return { id, price: Number(value) };
    }
    const result = await pg.query<{ price: number }>('SELECT price FROM lab18_prices WHERE sku = $1', [sku]);
    const price = result.rows[0].price;
    if (inBeforeProfile) this.localPrices.set(sku, { price, expires: Date.now() + 3200 });
    else await redis.set('lab18:price:' + sku, String(price), 'PX', 3200);
    return { id, price };
  }

  @Post('fixture-file')
  @HttpCode(200)
  async upload(@Body() data: { value: string }) {
    await writeFile(join(inBeforeProfile ? privateRoot : sharedRoot, 'fixture.txt'), data.value, 'utf8');
    return { id };
  }

  @Get('fixture-file')
  @Header('cache-control', 'no-store')
  async download() {
    const value = await readFile(join(inBeforeProfile ? privateRoot : sharedRoot, 'fixture.txt'), 'utf8')
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        throw new HttpException('fixture file absent', 404);
      });
    return { id, value };
  }

  @Get('slow')
  async slow(@Query('gate') gate: string) {
    const release = holdUntilReleased(gate);
    send({ type: 'request-started', gate });
    await release;
    return { id, gate };
  }

  @Get('cpu')
  async cpu(@Query('shared') shared: string) {
    const digest = pbkdf2Sync('synthetic catalog', 'atlas sample', 650000, 16, 'sha256').toString('hex');
    if (shared !== 'yes') return { id, digest };
    const conn = await gatePg.connect();
    try {
      await conn.query('BEGIN');
      await conn.query('SELECT pg_advisory_xact_lock(1818)');
      const result = await conn.query<{ pid: number }>('SELECT pg_backend_pid() AS pid, pg_sleep(0.36)');
      await conn.query('COMMIT');
      return { id, digest, pid: result.rows[0].pid };
    } catch (error) {
      await conn.query('ROLLBACK');
      throw error;
    } finally { conn.release(); }
  }
}

@Module({ controllers: [LabController] })
class LabModule {}

async function main() {
  if (process.env.LAB18_FIXTURE !== '1') throw Error('This origin only runs inside the lab harness');
  await mkdir(privateRoot, { recursive: true });
  await mkdir(sharedRoot, { recursive: true });
  await redis.connect();
  const app = await NestFactory.create(LabModule, { logger: false });
  await app.listen(Number(process.env.LAB18_PORT || '0'), process.env.LAB18_BIND || '127.0.0.1');
  const server = app.getHttpServer() as Server;
  send({ type: 'listening', port: (server.address() as AddressInfo).port });

  process.on('message', (command: Schedule | Release | { type: 'close' }) => {
    if (command.type === 'release') gates.get(command.gate)?.();
    if (command.type === 'schedule') void maintenance(command).catch(error => send({ type: 'error', error: String(error) }));
    if (command.type === 'close') {
      void (async () => {
        await app.close();
        await Promise.all([pg.end(), gatePg.end(), healthDB.end()]);
        await redis.quit();
        process.disconnect?.();
      })().catch(error => { console.error(error); process.exit(1); });
    }
  });
  process.on('SIGTERM', () => {
    // Ask the fixture load balancer to withdraw the origin; the orchestrator tells us when.
    draining = true;
    send({ type: 'withdrawing' });
  });
}
void main().catch(error => { console.error(error); process.exit(1); });
