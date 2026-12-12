import { createHash } from 'node:crypto';

// The customer-support projection is deliberately small: only these six fields
// influence the support view. Everything else in the Shopify payload is noise
// for this lab and must not trigger a "changed" notification.
export const PROJECTION_FIELDS = [
  'customer_email',
  'financial_status',
  'fulfillment_status',
  'total_price',
  'shipping_city',
  'support_note',
] as const;

export interface OrderProjection {
  customer_email: string | null;
  financial_status: string | null;
  fulfillment_status: string | null;
  total_price: string | null;
  shipping_city: string | null;
  support_note: string | null;
}

export interface ShopifyOrderPayload {
  id?: string | number;
  updated_at?: string;
  shop_domain?: string;
  email?: string | null;
  customer?: { email?: string | null } | null;
  financial_status?: string | null;
  fulfillment_status?: string | null;
  total_price?: string | number | null;
  shipping_address?: { city?: string | null } | null;
  note?: string | null;
}

export function projectOrder(payload: ShopifyOrderPayload): OrderProjection {
  return {
    customer_email: payload.email ?? payload.customer?.email ?? null,
    financial_status: payload.financial_status ?? null,
    fulfillment_status: payload.fulfillment_status ?? null,
    total_price: payload.total_price == null ? null : String(payload.total_price),
    shipping_city: payload.shipping_address?.city ?? null,
    support_note: payload.note ?? null,
  };
}

// Canonical form: fixed field order, [name, value] pairs, so the hash is stable
// regardless of the key order Shopify happens to send.
export function canonicalProjection(projection: OrderProjection): string {
  return JSON.stringify(PROJECTION_FIELDS.map((field) => [field, projection[field]]));
}

export function hashProjection(projection: OrderProjection): string {
  return createHash('sha256').update(canonicalProjection(projection)).digest('hex');
}
