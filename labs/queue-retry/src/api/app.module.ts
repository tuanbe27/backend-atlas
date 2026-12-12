import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { HealthController } from './health.controller';
import { RunsController } from './runs.controller';
import { RunsService } from './runs.service';
import { TraceService } from './trace.service';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: { level: 'info' },
    }),
  ],
  controllers: [HealthController, RunsController],
  providers: [RunsService, TraceService],
})
export class AppModule {}
