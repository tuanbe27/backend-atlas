import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger, LoggerModule } from 'nestjs-pino';
import { readConfig } from '../shared/config';
import { LabContext } from '../shared/context';
import { RunsController } from './runs.controller';
import { SummaryController } from './summary.controller';
import { OrdersController } from './orders.controller';
import { SyncController } from './sync.controller';
import { AdminCallsController } from './admin-calls.controller';

async function main(): Promise<void> {
  const cfg = readConfig();
  const ctx = new LabContext(cfg);
  await ctx.start();
  const app = await NestFactory.create({
    module: class ApiModule {},
    imports: [LoggerModule.forRoot({ pinoHttp: {
      level: process.env.LOG_LEVEL ?? 'info',
      // Prefer a route+status summary instead of logging raw request headers or bodies.
      serializers: { req: (req) => ({ id: req.id, method: req.method }), res: (res) => ({ statusCode: res.statusCode }) },
    } })],
    providers: [{ provide: LabContext, useValue: ctx }],
    controllers: [RunsController, SummaryController, OrdersController, SyncController, AdminCallsController],
  }, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  await app.listen(cfg.port, process.send ? '127.0.0.1' : '0.0.0.0');
  const close = () => { void app.close().then(() => ctx.close()).then(() => process.exit(0)); };
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  if (process.send) {
    process.once('disconnect', close);
    process.send({ port: app.getHttpServer().address().port });
  }
}

void main().catch((err: unknown) => {
  process.stderr.write(`Redis lab API failed to start: ${err instanceof Error ? err.message : 'unknown'}\n`);
  process.exit(1);
});
