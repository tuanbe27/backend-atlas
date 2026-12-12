import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Redis } from 'ioredis';
import {
  createRun,
  getMetrics,
  getOrderSnapshot,
  replayDlq,
  sweep,
} from '../shared/flow';
import { WebhookRuntime } from '../shared/runtime';
import { traceChannel } from '../shared/trace';
import { WEBHOOK_RUNTIME } from './runtime.token';
import { ReplayDto } from './dto/replay.dto';
import { handleWebhookErrors } from './http';

@Controller('runs')
export class RunsController {
  constructor(@Inject(WEBHOOK_RUNTIME) private readonly runtime: WebhookRuntime) {}

  @Post()
  createRun() {
    return handleWebhookErrors(() => createRun(this.runtime));
  }

  @Get(':runId/metrics')
  metrics(@Param('runId', ParseUUIDPipe) runId: string) {
    return handleWebhookErrors(() => getMetrics(this.runtime, runId));
  }

  @Get(':runId/orders/:orderId')
  order(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Param('orderId') orderId: string,
  ) {
    return handleWebhookErrors(() => getOrderSnapshot(this.runtime, runId, orderId));
  }

  @Post(':runId/sweeper/tick')
  @HttpCode(200)
  tick(@Param('runId', ParseUUIDPipe) runId: string) {
    return handleWebhookErrors(() => sweep(this.runtime, runId));
  }

  @Post(':runId/dlq/:webhookId/replay')
  @HttpCode(200)
  replay(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Param('webhookId') webhookId: string,
    @Body() dto: ReplayDto,
  ) {
    // clearFailMode defaults to true: the replay is meant to simulate a fixed bug.
    return handleWebhookErrors(() => replayDlq(this.runtime, runId, webhookId, dto.clearFailMode ?? true));
  }

  @Get(':runId/events')
  async events(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Req() _req: Request,
    @Res() res: Response,
  ) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const sub = new Redis(this.runtime.config.redisUrl);
    sub.on('message', (_channel, message) => {
      res.write(`data: ${message}\n\n`);
    });
    await sub.subscribe(traceChannel(runId));

    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 15000);

    res.on('close', () => {
      clearInterval(heartbeat);
      sub.disconnect();
    });
  }
}
