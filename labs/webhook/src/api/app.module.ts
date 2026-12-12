import { DynamicModule, INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { WebhookRuntime } from '../shared/runtime';
import { HealthController } from './health.controller';
import { RunsController } from './runs.controller';
import { WEBHOOK_RUNTIME } from './runtime.token';
import { WebhookController } from './webhook.controller';

export function createAppModule(runtime: WebhookRuntime, logLevel: string = 'info'): DynamicModule {
  @Module({
    imports: [LoggerModule.forRoot({ pinoHttp: { level: logLevel } })],
    controllers: [HealthController, RunsController, WebhookController],
    providers: [{ provide: WEBHOOK_RUNTIME, useValue: runtime }],
  })
  class AppModule {}

  return { module: AppModule };
}

export async function createWebhookApp(
  runtime: WebhookRuntime,
  logLevel: string = 'info',
): Promise<INestApplication> {
  // rawBody: true keeps the exact bytes Shopify signed, in addition to parsed JSON.
  const app = await NestFactory.create(createAppModule(runtime, logLevel), {
    rawBody: true,
    logger: logLevel === 'silent' ? false : undefined,
  });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
  );
  app.enableShutdownHooks();
  return app;
}
