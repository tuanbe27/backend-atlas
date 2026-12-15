import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Pool } from 'pg';

export function text(value: unknown, limit = 128): string {
  if (typeof value !== 'string' || !value.length || value.length > limit)
    throw new BadRequestException();
  return value;
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException();
  return value as Record<string, unknown>;
}

const columns = new Map([['id', 'id'], ['name', 'name']]);
const directions = new Map([['asc', 'ASC'], ['desc', 'DESC']]);

// The SQL fragments are constants from the server, never client-supplied identifiers.
export async function products(db: Pool, query: Record<string, unknown>) {
  if (Object.keys(query).some(k => !['category', 'sort', 'direction'].includes(k)))
    throw new BadRequestException();
  const column = columns.get(text(query.sort ?? 'id'));
  const direction = directions.get(text(query.direction ?? 'asc'));
  if (!column || !direction) throw new BadRequestException();
  const category = query.category === undefined ? null : text(query.category, 48);
  const result = await db.query(
    `SELECT id, name FROM products WHERE ($1::text IS NULL OR category = $1)
     ORDER BY ${column} ${direction}, id ASC`, [category],
  );
  return result.rows;
}

// Only dictionaries and primitive leaves. Rebuild both operands rather than
// assigning arbitrary subtrees into an already constructed object.
const reserved = new Set(['__proto__', 'constructor', 'prototype']);
export function mergeSettings(base: unknown, patch: unknown, depth = 0): Record<string, unknown> {
  if (depth > 6) throw new BadRequestException();
  const out: Record<string, unknown> = Object.create(null);
  for (const source of [record(base), record(patch)]) {
    for (const [key, value] of Object.entries(source)) {
      if (reserved.has(key)) continue;
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) out[key] = value;
      else {
        const prior = out[key];
        out[key] = mergeSettings(prior && typeof prior === 'object' ? prior : {}, value, depth + 1);
      }
    }
  }
  return out;
}

export function validSlug(value: unknown): boolean {
  return typeof value === 'string' && value.length <= 48 && /^[a-z][a-z0-9-]*$/.test(value);
}

// One file under a fixture-owned read-only directory. No second decoding.
export async function downloadPath(root: string, input: unknown) {
  const name = text(input, 80);
  if (isAbsolute(name) || !/^[a-zA-Z0-9_-]+\.txt$/.test(name)) throw new BadRequestException();
  const base = await realpath(root);
  const candidate = await realpath(resolve(base, name)).catch(() => { throw new BadRequestException(); });
  const delta = relative(base, candidate);
  if (isAbsolute(delta) || delta.split(sep).includes('..') || delta !== name)
    throw new BadRequestException();
  return candidate;
}

export const maxBytes = 16 * 1024;
const png = Buffer.from('89504e470d0a1a0a', 'hex');
export function uploadName(body: unknown) {
  if (!Buffer.isBuffer(body)) throw new BadRequestException();
  if (body.length > maxBytes) throw new PayloadTooLargeException();
  if (body.length <= png.length || !body.subarray(0, png.length).equals(png))
    throw new BadRequestException();
  return randomUUID() + '.png';
}

const destinations = new Set(['/account', '/orders']);
export function localDestination(next: unknown) {
  const path = text(next);
  if (!destinations.has(path)) throw new BadRequestException();
  return path;
}

const entities = new Map([['&', '&amp;'], ['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;'], ["'", '&#39;']]);
export function htmlText(value: unknown) {
  return text(value).replace(/[&<>"']/g, character => entities.get(character)!);
}
