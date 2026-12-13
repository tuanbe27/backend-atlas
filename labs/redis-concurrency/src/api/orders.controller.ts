import { BadRequestException, Body, Controller, Param, Post } from '@nestjs/common';
import { addOrder } from '../shared/cache';
import { LabContext } from '../shared/context';

@Controller('runs/:runId/shops/:shop')
export class OrdersController {
  constructor(private readonly ctx: LabContext) {}

  @Post('orders')
  create(@Param('runId') runId: string, @Param('shop') shop: string, @Body() body: unknown) {
    if (
      !body || typeof body !== 'object' || Object.keys(body).length !== 1 ||
      !('totalCents' in body) || typeof body.totalCents !== 'number' ||
      !Number.isSafeInteger(body.totalCents) || body.totalCents <= 0
    ) {
      throw new BadRequestException('expected { totalCents: positive safe integer }');
    }
    return addOrder(this.ctx, runId, shop, body.totalCents);
  }
}
