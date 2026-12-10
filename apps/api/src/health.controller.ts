import { Controller, Get } from '@nestjs/common';

const startedAt = new Date().toISOString();

@Controller()
export class HealthController {
  /** Liveness: the process is up. Used by Docker healthcheck and uptime monitoring. */
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  /** Which build is running — lets the web UI and the deploy dashboard show the live commit. */
  @Get('info')
  info() {
    return {
      name: 'backend-atlas-api',
      commit: process.env.COMMIT_SHA ?? 'local',
      startedAt,
      node: process.version,
    };
  }
}
