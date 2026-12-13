import { Controller, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { LabContext } from '../shared/context';
import { takeAdminToken } from '../shared/rate-limit';

@Controller('runs/:runId/shops/:shop')
export class AdminCallsController {
  constructor(private readonly ctx: LabContext) {}

  @Post('admin-calls')
  async call(
    @Param('runId') runId: string,
    @Param('shop') shop: string,
    @Res() res: Response,
  ) {
    const { allowed, retryAfterSeconds } = await takeAdminToken(this.ctx, runId, shop);
    if (!allowed) {
      res.setHeader('Retry-After', retryAfterSeconds);
      return res.status(429).json({ shop, allowed });
    }
    // Simulate a successful Admin API call locally, without contacting Shopify.
    return res.status(200).json({ shop, allowed });
  }
}
