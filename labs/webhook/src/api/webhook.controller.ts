import { Controller, HttpCode, Inject, Param, ParseUUIDPipe, Post, RawBodyRequest, Req } from '@nestjs/common';
import type { Request } from 'express';
import { receiveWebhook } from '../shared/flow';
import { WebhookRuntime } from '../shared/runtime';
import { WEBHOOK_RUNTIME } from './runtime.token';
import { handleWebhookErrors } from './http';

@Controller('runs')
export class WebhookController {
  constructor(@Inject(WEBHOOK_RUNTIME) private readonly runtime: WebhookRuntime) {}

  @Post(':runId/webhooks/shopify')
  @HttpCode(200)
  receive(
    @Param('runId', ParseUUIDPipe) runId: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    // rawBody is the exact buffer Shopify signed; never re-serialize the JSON.
    const rawBody = req.rawBody ?? Buffer.alloc(0);

    return handleWebhookErrors(() =>
      receiveWebhook(this.runtime, {
        runId,
        rawBody,
        hmacSignature: req.get('x-shopify-hmac-sha256'),
        webhookId: req.get('x-shopify-webhook-id'),
        topic: req.get('x-shopify-topic'),
        shopDomain: req.get('x-shopify-shop-domain'),
        triggeredAt: req.get('x-shopify-triggered-at'),
        failMode: req.get('x-lab-fail-mode'),
      }),
    );
  }
}
