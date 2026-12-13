import { BadRequestException, Controller, Param, Post, Req, Res, type RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { config } from '../shared/config';
import { requireRun, validateShop } from '../shared/db';
import { validSignature } from '../shared/hmac';
import { bump } from '../shared/metrics';
import { provideToken } from '../shared/refresh';
import { emit } from '../shared/trace';

@Controller('internal/runs/:runId/shops/:shop/token')
export class ProviderController {
  @Post()
  async token(
    @Param('runId') runId: string, @Param('shop') shop: string,
    @Req() req: RawBodyRequest<Request>, @Res() res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    const mode = req.get('X-Lab-Fail-Mode');
    if (mode !== undefined && (!config.labMode || !['refresh-5xx-once', 'refresh-invalid'].includes(mode))) {
      throw new BadRequestException('Invalid fail mode');
    }
    validateShop(shop);
    await requireRun(runId);
    // Refuse a nonempty body that the JSON parser could not capture. Never sign re-serialized JSON.
    if (!req.rawBody && (Number(req.get('content-length')) > 0 || req.get('transfer-encoding'))) {
      throw new BadRequestException('Expected JSON');
    }
    const rawBody = req.rawBody ?? Buffer.alloc(0);
    if (!validSignature(req.get('X-Atlas-Timestamp'), req.get('X-Atlas-Signature'), req.method, req.originalUrl, rawBody)) {
      await bump(runId, 'provider_rejected');
      await emit(runId, 'provider_rejected', { shop });
      return res.status(401).json({ error: 'unauthorized' });
    }
    if (rawBody.length && !/^\s*\{\s*\}\s*$/.test(rawBody.toString('utf8'))) {
      throw new BadRequestException('Expected an empty object');
    }
    const result = await provideToken(runId, shop, mode);
    if (result.status !== 200) {
      if (result.status === 409) return res.status(409).json({ error: 'needs_reauth' });
      if (result.status === 404) return res.status(404).json({ error: 'not_found' });
      return res.status(503).set('Retry-After', '1').json({ error: 'temporarily_unavailable' });
    }
    const { kind, accessToken, expiresAt } = result;
    await bump(runId, 'provider_ok');
    await emit(runId, 'provider_ok', { shop, kind });
    return res.status(200).json({ shop, kind, accessToken, expiresAt });
  }
}
