import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config';

export function validSignature(
  timestamp: string | undefined,
  signature: string | undefined,
  method: string,
  path: string,
  rawBody: Buffer,
): boolean {
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || !signature || !/^[0-9a-f]{64}$/i.test(signature)) {
    return false;
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > config.hmacMaxSkewS) return false;

  const expected = createHmac('sha256', config.providerHmacSecret)
    .update(`${timestamp}.${method}.${path}.`)
    .update(rawBody)
    .digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}
