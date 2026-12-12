import { createHmac, timingSafeEqual } from 'node:crypto';

// Shopify signs the exact raw request body (no timestamp header involved).
export function signRawBody(secret: string, rawBody: Buffer | string): string {
  return createHmac('sha256', secret).update(rawBody).digest('base64');
}

function matchesHmac(secret: string, rawBody: Buffer, providedBase64: string): boolean {
  let provided: Buffer;
  try {
    provided = Buffer.from(providedBase64, 'base64');
  } catch {
    return false;
  }

  const expected = createHmac('sha256', secret).update(rawBody).digest();
  // timingSafeEqual throws when lengths differ, so compare lengths first.
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

export type HmacMatch = 'current' | 'previous' | null;

export function verifyShopifyHmac(
  rawBody: Buffer,
  providedBase64: string | undefined,
  currentSecret: string,
  previousSecret?: string,
): HmacMatch {
  if (!providedBase64) return null;
  if (matchesHmac(currentSecret, rawBody, providedBase64)) return 'current';
  if (previousSecret && matchesHmac(previousSecret, rawBody, providedBase64)) return 'previous';
  return null;
}
