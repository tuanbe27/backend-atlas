import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  Param,
  Query,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import { readSummary } from '../shared/cache';
import { LabContext } from '../shared/context';

@Controller('runs/:runId/shops/:shop')
export class SummaryController {
  constructor(private readonly ctx: LabContext) {}

  @Get('summary')
  async summary(
    @Param('runId') runId: string,
    @Param('shop') shop: string,
    @Query('mode') mode: string = 'lock',
    @Headers('x-lab-fail-mode') failMode: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (mode !== 'naive' && mode !== 'lock') throw new BadRequestException('invalid mode');
    if (failMode !== undefined && (!this.ctx.config.labMode || failMode !== 'crash-rebuild')) {
      throw new BadRequestException('Unsupported or disabled lab fail mode');
    }
    const result = await readSummary(this.ctx, runId, shop, mode, failMode);
    if (result === null) {
      res.setHeader('Retry-After', '1');
      throw new ServiceUnavailableException('rebuild timed out');
    }
    return result;
  }
}
