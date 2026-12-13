import { BadRequestException, Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { requireRun, tx, validateShop } from '../shared/db';
import { evaluateFlag, invalidateFlag, writeFlag } from '../shared/flags';

function checkName(name: string) {
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name)) throw new BadRequestException('Invalid flag name');
}

@Controller('runs/:runId/flags/:name')
export class FlagsController {
  @Put()
  async put(@Param('runId') runId: string, @Param('name') name: string, @Body() body: unknown) {
    checkName(name);
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some((k) => !['percent', 'killed', 'reason'].includes(k))) {
      throw new BadRequestException('Invalid flag change');
    }
    const { percent, killed = false, reason } = body as Record<string, unknown>;
    if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 0 || percent > 100
      || typeof killed !== 'boolean' || typeof reason !== 'string' || !reason.trim() || reason.length > 256) {
      throw new BadRequestException('Invalid percent, killed or reason');
    }
    await requireRun(runId);
    await tx((client) => writeFlag(runId, name, { percent, killed, actor: 'operator', reason: reason.trim() }, client));
    invalidateFlag(runId, name);
    return { percent, killed };
  }

  @Get('evaluate')
  async evaluate(@Param('runId') runId: string, @Param('name') name: string, @Query('shop') shop: string) {
    checkName(name);
    validateShop(shop);
    await requireRun(runId);
    return evaluateFlag(runId, name, shop);
  }
}
