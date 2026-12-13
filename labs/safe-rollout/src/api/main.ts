import 'reflect-metadata';
import { ArgumentsHost, Catch, type ExceptionFilter, HttpException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { LoggerModule } from 'nestjs-pino';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pino from 'pino';
import { config, required } from '../shared/config';
import { encryptionKey } from '../shared/crypto';
import { pool, tx } from '../shared/db';
import { RunsController } from './runs.controller';
import { FlagsController } from './flags.controller';
import { ProviderController } from './provider.controller';
import { MigrationController } from './migration.controller';

const logger = pino();
const LogModule = LoggerModule.forRoot({
  pinoHttp: {
    // Do not put any body, URL/query or header values in the serialized request/response.
    wrapSerializers: false,
    serializers: {
      req: (req: { method?: string }) => ({ method: req.method }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
      err: () => ({ message: 'request failed' }),
    },
    redact: {
      paths: [
        'req.headers.authorization', 'req.headers["x-atlas-signature"]', 'req.headers["x-atlas-timestamp"]',
        'req.headers["x-shopify-access-token"]', 'req.headers["x-lab-wrong-access-token"]',
        'req.body', 'res.body', 'client_secret',
      ],
      remove: true,
    },
  },
});
@Catch()
class SafeExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) { res.end(); return; }
    if (error instanceof HttpException) {
      const status = error.getStatus();
      const payload = error.getResponse();
      res.status(status).send(typeof payload === 'string' ? { statusCode: status, message: payload } : payload);
      return;
    }
    logger.error('request failed internally');
    res.status(500).json({ error: 'internal_error' });
  }
}
@Module({imports:[LogModule], controllers:[RunsController, FlagsController, MigrationController]})
class PublicModule {}
@Module({imports:[LogModule], controllers:[ProviderController]})
class InternalModule {}

async function main() {
  required('DATABASE_URL');
  encryptionKey();
  void config.providerHmacSecret;
  if (config.shopifyTimeoutMs >= config.refreshLockTimeoutMs) {
    throw new Error('SHOPIFY_TIMEOUT_MS must be less than REFRESH_LOCK_TIMEOUT_MS');
  }
  const sql = await readFile(resolve(__dirname, '../../migrations/001_init.sql'), 'utf8');
  await tx(async client => {
    await client.query('SELECT pg_advisory_xact_lock(80012001)');
    await client.query(sql);
  });
  const publicApp = await NestFactory.create(PublicModule, { logger: false, rawBody: true });
  const providerApp = await NestFactory.create(InternalModule, { logger: false, rawBody: true });
  publicApp.use((req: Request, res: Response, next: NextFunction) => {
    if (req.headers["x-lab-fail-mode"] !== undefined) {
      res.status(400).json({error:"invalid_request"});
      return;
    }
    next();
  });
  for (const app of [publicApp, providerApp]) app.useGlobalFilters(new SafeExceptionFilter());
  await publicApp.listen(config.apiPort, config.host);
  await providerApp.listen(config.providerPort, config.host);
  const apiPort = publicApp.getHttpServer().address().port as number;
  const providerPort = providerApp.getHttpServer().address().port as number;
  logger.info({ apiPort, providerPort }, 'safe rollout ready');
  process.send?.({ apiPort, providerPort });
  const cleanup = setInterval(() => {
    void pool.query('DELETE FROM runs WHERE expires_at <= now()').catch(() => logger.warn('expired run cleanup failed'));
  }, 15_000);
  cleanup.unref();
  const stop = async () => {
    clearInterval(cleanup);
    await Promise.all([publicApp.close(), providerApp.close()]);
    await pool.end();
    if (process.connected) process.disconnect();
  };
  process.once('SIGTERM', () => { void stop().catch(() => { process.exitCode = 1; }); });
}
void main().catch(() => { logger.fatal('safe rollout boot failed; check configuration and Postgres'); process.exit(1); });
