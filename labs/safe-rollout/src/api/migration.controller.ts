import { BadRequestException, Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { requireRun } from '../shared/db';
import { migrateBatch, purgeLegacy, retryFailed } from '../shared/migration';

@Controller('runs/:runId')
export class MigrationController {
  @Post('migrations/expiring-tokens/run')
  @HttpCode(200)
  async run(@Param('runId') runId: string, @Body() body: unknown) {
    if (!body || typeof body !== 'object' || !('batchSize' in body) || Object.keys(body).length !== 1 ||
      typeof body.batchSize !== 'number' || !Number.isInteger(body.batchSize) ||
      body.batchSize < 1 || body.batchSize > 100) {
      throw new BadRequestException('expected { batchSize: integer 1..100 }');
    }
    await requireRun(runId);
    return migrateBatch(runId, body.batchSize);
  }

  @Post('migrations/expiring-tokens/retry-failed')
  @HttpCode(200)
  async retry(@Param('runId') runId: string) {
    await requireRun(runId);
    return retryFailed(runId);
  }

  @Post('maintenance/purge-legacy')
  @HttpCode(200)
  async purge(@Param('runId') runId: string) {
    await requireRun(runId);
    return purgeLegacy(runId);
  }
}
