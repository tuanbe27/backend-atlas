import { BadRequestException, Body, Controller, HttpCode, NotFoundException,
  Post, Res, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Response } from 'express';
import { Pool } from 'pg';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export function bounded(name: string, fallback: number, max: number) {
  const text = process.env[name] ?? String(fallback);
  if (!/^[1-9]\d*$/.test(text) || Number(text) > max) throw new Error('Invalid ' + name);
  return Number(text);
}

@Controller()
export class Orders {
  private readonly ttl = bounded('RUN_TTL_MINUTES', 30, 1440);
  constructor(private readonly pool: Pool) {}

  @Post('orders')
  @HttpCode(200)
  async create(@Body() data: unknown) {
    if (!data || typeof data !== 'object' || Object.keys(data).length !== 1 ||
        !('runId' in data) || typeof data.runId !== 'string' || !uuid.test(data.runId)) {
      throw new BadRequestException('Expected {runId: UUID}');
    }
    const orderId = randomUUID();
    try {
      await this.pool.query(
        "INSERT INTO orders (run_id, order_id, expires_at) VALUES ($1, $2, now() + $3 * interval '1 minute')",
        [data.runId, orderId, this.ttl],
      );
    } catch {
      throw new ServiceUnavailableException();
    }
    return { runId: data.runId, orderId };
  }

  @Post('__lab/slow-order')
  @HttpCode(200)
  async slow(@Body() data: unknown, @Res({ passthrough: true }) response: Response) {
    if (process.env.LAB_MODE !== 'true') throw new NotFoundException();
    // Inform the HTTP client that the request has entered the in-flight set.
    response.writeProcessing();
    await delay(2000);
    return this.create(data);
  }
}
