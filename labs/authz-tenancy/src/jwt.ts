import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createPublicKey, verify } from 'node:crypto';
import type { Trust } from './ports';

export interface Principal {
  sub: string;
  shop: string;
  role: 'staff' | 'owner';
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

// This is a closed lab profile, not a general JOSE implementation.
export function validHeader(header: unknown): header is { kid: string } {
  return object(header) && header.typ === 'JWT' && header.alg === 'RS256'
    && identifier(header.kid) && Object.keys(header).length === 3;
}

function decode(segment: string) {
  const bytes = Buffer.from(segment, 'base64url');
  if (!bytes.length || bytes.toString('base64url') !== segment) throw new UnauthorizedException();
  return bytes;
}

async function signingKey(trust: Trust, kid: string) {
  const url = new URL('/.well-known/jwks.json', trust.issuer);
  if (url.protocol !== 'https:' || url.origin !== trust.issuer) throw new UnauthorizedException();
  const response = await trust.keys(url, { redirect: 'manual', signal: AbortSignal.timeout(2000) });
  if (response.status !== 200 || response.redirected) throw new UnauthorizedException();
  const document: unknown = await response.json();
  if (!object(document) || !Array.isArray(document.keys)) throw new UnauthorizedException();
  const matches = document.keys.filter(key => object(key) && key.kid === kid);
  const entry: unknown = matches[0];
  if (matches.length !== 1 || !object(entry) || entry.alg !== 'RS256'
    || entry.kty !== 'RSA' || entry.use !== 'sig' || typeof entry.n !== 'string'
    || typeof entry.e !== 'string' || 'd' in entry) throw new UnauthorizedException();
  const key = createPublicKey({ key: { kty: 'RSA', n: entry.n, e: entry.e }, format: 'jwk' });
  if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new UnauthorizedException();
  return key;
}

export async function authenticate(
  auth: string | undefined, trust: Trust, clock: () => number,
): Promise<Principal> {
  let principal: Principal;
  try {
    if (!auth || auth.length > 8192) throw new UnauthorizedException();
    const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/i.exec(auth);
    if (!match) throw new UnauthorizedException();
    const [, head, data, signature] = match;
    const header: unknown = JSON.parse(decode(head).toString('utf8'));
    if (!validHeader(header)) throw new UnauthorizedException();
    const key = await signingKey(trust, header.kid);
    if (!verify('RSA-SHA256', Buffer.from(head + '.' + data), key, decode(signature))) {
      throw new UnauthorizedException();
    }
    const claims: unknown = JSON.parse(decode(data).toString('utf8'));
    const now = clock();
    if (!object(claims) || claims.iss !== trust.issuer || claims.aud !== trust.audience
      || !identifier(claims.sub) || !identifier(claims.shop)
      || (claims.role !== 'staff' && claims.role !== 'owner')
      || typeof claims.exp !== 'number' || !Number.isSafeInteger(claims.exp) || claims.exp <= now
      || (claims.nbf !== undefined && (typeof claims.nbf !== 'number'
        || !Number.isSafeInteger(claims.nbf) || claims.nbf > now))) {
      throw new UnauthorizedException();
    }
    principal = { sub: claims.sub, shop: claims.shop, role: claims.role };
  } catch {
    // Parsing, verification and key service errors have the same public response.
    throw new UnauthorizedException();
  }
  if (principal.shop !== trust.shop) throw new ForbiddenException();
  return principal;
}
