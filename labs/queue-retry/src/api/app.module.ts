import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { HealthController } from './health.controller';
import { RunsController } from './runs.controller';
import { RunsService } from './runs.service';
import { TraceService } from './trace.service';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: { level: 'info' },
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 30 }]),
  ],
  controllers: [HealthController, RunsController],
  providers: [
    RunsService,
    TraceService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
