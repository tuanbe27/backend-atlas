import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { getConfig } from '../shared/config';
import { runMigrations } from '../shared/migrate';

async function bootstrap() {
  const config = getConfig();
  await runMigrations(config.databaseUrl);

  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
  );
  app.enableShutdownHooks();
  await app.listen(config.port, '0.0.0.0');
}

bootstrap();
