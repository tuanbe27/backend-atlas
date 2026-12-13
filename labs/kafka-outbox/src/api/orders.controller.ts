import {
  BadRequestException, Body, ConflictException, Controller, Delete, InternalServerErrorException,
  NotFoundException, Param, ParseUUIDPipe, Patch, Post,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { config, labMode } from '../shared/config';
import { tx } from '../shared/db';
import { takeFault } from '../shared/faults';
import { appendOrder, type OrderRow } from '../shared/outbox';

function fields(body: unknown, allowed: string[]) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !allowed.includes(key))) {
    throw new BadRequestException('Invalid order body');
  }
  return body as Record<string, unknown>;
}

function validateCents(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10_000_000) {
    throw new BadRequestException('totalCents must be an integer from 0 to 10000000');
  }
}

async function requireRun(client: PoolClient, runId: string, creating: boolean) {
  // Serialize concurrent creates before counting. Updates only need protection
  // against run deletion; UPDATE orders itself serializes versions per order.
  const lock = creating ? 'FOR UPDATE' : 'FOR KEY SHARE';
  const result = await client.query(
    'SELECT 1 FROM runs WHERE run_id=$1 AND ready AND expires_at>now() ' + lock, [runId]);
  if (!result.rowCount) throw new NotFoundException('Run not found');
}

@Controller('runs/:runId/orders')
export class OrdersController {
  @Post()
  async create(@Param('runId', ParseUUIDPipe) runId: string, @Body() body: unknown) {
    const { shop, totalCents } = fields(body, ['shop', 'totalCents']);
    if (typeof shop !== 'string' || shop.length > 255 || !/^[a-z0-9-]+\.myshopify\.com$/.test(shop)) {
      throw new BadRequestException('Invalid shop');
    }
    validateCents(totalCents);
    // Consume one-shot hooks independently of the transaction being rolled back.
    const chosen = labMode ? await takeFault(runId, 'next-order-id') : undefined;
    const rollback = labMode && await takeFault(runId, 'rollback-order') !== undefined;
    return tx(async client => {
      await requireRun(client, runId, true);
      const { rows: [count] } = await client.query(
        'SELECT count(*)::int AS n FROM orders WHERE run_id=$1', [runId]);
      if (count.n >= config.maxOrders) throw new ConflictException('Order limit reached');
      const { rows: [order] } = await client.query<OrderRow>(
        `INSERT INTO orders(run_id,order_id,shop,status,total_cents,version)
         VALUES($1,$2,$3,'created',$4,1) ON CONFLICT DO NOTHING RETURNING *`,
        [runId, chosen ?? randomUUID(), shop, totalCents]);
      if (!order) throw new ConflictException('Order already exists');
      if (rollback) throw new InternalServerErrorException('Injected order rollback');
      return appendOrder(client, order, 'order.created');
    });
  }

  @Patch(':orderId')
  patch(@Param('runId', ParseUUIDPipe) runId: string,
        @Param('orderId', ParseUUIDPipe) orderId: string, @Body() body: unknown) {
    const { status, totalCents } = fields(body, ['status', 'totalCents']);
    if (status === undefined && totalCents === undefined) throw new BadRequestException('Empty update');
    if (totalCents !== undefined) validateCents(totalCents);
    if (status !== undefined && (typeof status !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(status)
        || status === 'cancelled')) throw new BadRequestException('Invalid status; use DELETE to cancel');
    return this.update(runId, orderId, status, totalCents);
  }

  @Delete(':orderId')
  cancel(@Param('runId', ParseUUIDPipe) runId: string, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return this.update(runId, orderId, 'cancelled');
  }

  private update(runId: string, orderId: string, status?: string, totalCents?: number) {
    return tx(async client => {
      await requireRun(client, runId, false);
      const { rows: [order] } = await client.query<OrderRow>(
        `UPDATE orders SET status=coalesce($3,status), total_cents=coalesce($4,total_cents),
           version=version+1, updated_at=clock_timestamp()
         WHERE run_id=$1 AND order_id=$2 AND status<>'cancelled' RETURNING *`,
        [runId, orderId, status, totalCents]);
      if (!order) throw new NotFoundException('Active order not found');
      return appendOrder(client, order, status === 'cancelled' ? 'order.cancelled' : 'order.updated');
    });
  }
}
