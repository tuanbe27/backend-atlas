import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { getConfig } from '../shared/config';
import { CreateOrderDto } from './dto/create-order.dto';
import { RedriveDto } from './dto/redrive.dto';
import { RunsService } from './runs.service';
import { TraceService } from './trace.service';

@Controller('runs')
export class RunsController {
  constructor(
    private readonly runsService: RunsService,
    private readonly trace: TraceService,
  ) {}

  @Post()
  createRun() {
    return this.runsService.createRun();
  }

  @Post(':runId/orders')
  createOrder(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() dto: CreateOrderDto,
  ) {
    return this.runsService.createOrder(runId, dto);
  }

  @Get(':runId')
  getRun(@Param('runId', ParseUUIDPipe) runId: string) {
    return this.runsService.getRun(runId);
  }

  @Get(':runId/dlq')
  getDlq(@Param('runId', ParseUUIDPipe) runId: string) {
    return this.runsService.getDlq(runId);
  }

  @Post(':runId/dlq/redrive')
  redrive(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() dto: RedriveDto,
  ) {
    return this.runsService.redrive(runId, dto);
  }

  @Get(':runId/events')
  async streamEvents(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const ip = req.ip ?? 'unknown';
    if (!this.trace.tryAcquireSse(ip)) {
      throw new HttpException('Too many SSE connections', HttpStatus.TOO_MANY_REQUESTS);
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.setTimeout(getConfig().sseIdleTimeoutMs, () => res.end());

    const subscription = await this.trace.subscribe(runId, (event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });

    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 15000);

    res.on('close', () => {
      clearInterval(heartbeat);
      this.trace.releaseSse(ip);
      void subscription.close();
    });
  }
}
