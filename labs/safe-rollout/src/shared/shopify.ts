import { config, required } from './config';

export const exchangeGrant = 'urn:ietf:params:oauth:grant-type:token-exchange';
export const offlineType = 'urn:shopify:params:oauth:token-type:offline-access-token';
export type TokenPair = {
  access_token: string; refresh_token: string; expires_in: number; refresh_token_expires_in: number;
};
export class ShopifyError extends Error {
  constructor(readonly status: number, readonly code: string) { super('fake Shopify request failed'); }
}
function base() {
  const url = new URL(required('SHOPIFY_BASE_URL'));
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', 'lab8-fake-shopify'].includes(url.hostname)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('SHOPIFY_BASE_URL must point to the local fake service');
  }
  return url.origin;
}
function credentials() {
  return { client_id: required('SHOPIFY_CLIENT_ID'), client_secret: required('SHOPIFY_CLIENT_SECRET') };
}
async function post(path: string, body: object, extra: Record<string, string> = {}) {
  const URL = base() + path;
  try {
    const response = await fetch(URL, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(config.shopifyTimeoutMs),
      headers: { 'content-type': 'application/json', ...extra },
      body: JSON.stringify(body),
    });
    const data = await response.json() as Record<string, unknown>;
    if (!response.ok) {
      const known = ['invalid_request','invalid_subject_token','invalid_client','capacity','unavailable'];
      const code = typeof data.error === 'string' && known.includes(data.error) ? data.error : 'upstream_error';
      throw new ShopifyError(response.status, code);
    }
    return data;
  } catch (error) {
    if (error instanceof ShopifyError) throw error;
    throw new ShopifyError(0, 'network_error');
  }
}
function scope(runId: string, shop: string) {
  return { 'x-lab-run-id': runId, 'x-lab-shop': shop };
}
async function issue(runId: string, shop: string, body: object, failMode?: string): Promise<TokenPair> {
  const payload = await post('/admin/oauth/access_token', { ...credentials(), ...body },
    { ...scope(runId, shop), ...(config.labMode && failMode ? { 'x-lab-fail-mode': failMode } : {}) });
  const { access_token, refresh_token, expires_in, refresh_token_expires_in } = payload;
  if (typeof access_token !== 'string' || !access_token || typeof refresh_token !== 'string' || !refresh_token
    || typeof expires_in !== 'number' || !Number.isInteger(expires_in) || expires_in < 1
    || typeof refresh_token_expires_in !== 'number' || !Number.isInteger(refresh_token_expires_in) || refresh_token_expires_in < 1) {
    throw new ShopifyError(502, 'invalid_response');
  }
  return { access_token, refresh_token, expires_in, refresh_token_expires_in };
}
export function exchange(runId: string, shop: string, token: string) {
  return issue(runId, shop, { grant_type: exchangeGrant, subject_token: token,
    subject_token_type: offlineType, requested_token_type: offlineType, expiring: 1 });
}
export function requestRefresh(runId: string, shop: string, refreshToken: string, failMode?: string) {
  return issue(runId, shop, { grant_type: 'refresh_token', refresh_token: refreshToken }, failMode);
}
export async function verifyAccess(runId: string, shop: string, accessToken: string): Promise<boolean> {
  const key = config.labBug === 'verify-wrong-header' ? 'x-lab-wrong-access-token' : 'x-shopify-access-token';
  try {
    await post('/admin/api/graphql.json', { query: '{ shop { name } }' }, { ...scope(runId, shop), [key]: accessToken });
    return true;
  } catch (error) {
    if (error instanceof ShopifyError) return false;
    throw error;
  }
}
export async function seedFake(runId: string, expiresAt: number, shops: {shop: string; legacyToken: string}[]) {
  await post('/internal/seed', { ...credentials(), runId, expiresAt, shops });
}
