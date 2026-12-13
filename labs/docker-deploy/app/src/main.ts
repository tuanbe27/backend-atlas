import 'reflect-metadata';
import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger, LoggerModule } from 'nestjs-pino';
import type { NextFunction, Request, Response } from 'express';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { Pool } from 'pg';
import { bounded, Orders } from './orders';

let draining = false;

@Controller('health')
class Health {
  constructor(private readonly pool: Pool) {}

  @Get('live')
  live() { return { live: true }; }

  @Get('ready')
  async ready() {
    if (draining) throw new ServiceUnavailableException();
    try {
      await this.pool.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException();
    }
    if (draining) throw new ServiceUnavailableException();
    return { ready: true };
  }
}

@Module({
  imports: [LoggerModule.forRoot({ pinoHttp: { autoLogging: false, quietReqLogger: true } })],
  controllers: [Health, Orders],
  providers: [{
    provide: Pool,
    useFactory: () => new Pool({ max: 5, connectionTimeoutMillis: 4000, statement_timeout: 3000 }),
  }],
})
class Lab {}

async function main() {
  const grace = bounded('SHUTDOWN_GRACE_MS', 6000, 9000);
  const app = await NestFactory.create(Lab, { bufferLogs: true });
  const log = app.get(Logger);
  app.useLogger(log);
  const pool = app.get(Pool);
  pool.on('error', () => log.warn('Idle database connection dropped'));
  await pool.query(readFileSync('migrations/001_init.sql', 'utf8'));
  const expire = () => pool.query('DELETE FROM orders WHERE expires_at <= now()');
  await expire();
  const cleanup = setInterval(() => {
    void expire().catch(() => log.warn('Expiry sweep unavailable'));
  }, 30_000);

  // Keep probes reachable during drain, but admit no new application work.
  const active = new Set<Response>();
  let drained: (() => void) | undefined;
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health/live' || req.path === '/health/ready') return next();
    if (draining) return res.sendStatus(503);
    active.add(res);
    const done = () => {
      if (active.delete(res) && !active.size) drained?.();
    };
    res.once('finish', done);
    res.once('close', done);
    next();
  });
  const server: Server = await app.listen(3009, '0.0.0.0');

  process.once('SIGTERM', async () => {
    draining = true;
    clearInterval(cleanup);
    log.log('SIGTERM: draining ' + active.size);
    // Bound the whole shutdown, including a wedged client or database.
    const deadline = setTimeout(() => {
      log.warn('Grace period expired');
      server.closeAllConnections();
      process.exit(0);
    }, grace);
    if (active.size) await new Promise<void>(resolve => { drained = resolve; });
    server.close();
    await pool.end();
    clearTimeout(deadline);
    log.log('Pool closed');
    process.exitCode = 0;
  });
}

main().catch(() => {
  console.error('Could not initialize Lab 9. Check DB availability and configuration.');
  process.exit(1);
});
