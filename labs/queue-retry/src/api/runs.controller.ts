import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CreateOrderDto } from './dto/create-order.dto';
import { RunsService } from './runs.service';

@Controller('runs')
export class RunsController {
  constructor(private readonly runsService: RunsService) {}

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
}
