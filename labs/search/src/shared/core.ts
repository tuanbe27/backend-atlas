import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Client } from '@elastic/elasticsearch';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import { BadRequestException } from '@nestjs/common';

export const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 16 });
export const es = new Client({ node: 'http://es:9200' });
const kafka = new KafkaJS.Kafka({ 'bootstrap.servers': 'kafka:9092', 'allow.auto.create.topics': false });
export const admin = kafka.admin();
export const producer = kafka.producer({
  partitioner: 'murmur2_random', 'enable.idempotence': true, 'max.in.flight.requests.per.connection': 1, acks: -1,
});
export async function close() {
  await Promise.all([admin.disconnect(), producer.disconnect(), pool.end(), es.close()]);
}

export function limit(key: string, fallback: number) {
  const n = Number(process.env[key] ?? fallback);
  if (!Number.isSafeInteger(n) || n < 1 || n > 100000) throw new Error('Invalid ' + key);
  return n;
}

export function names(id: string) {
  const run = id.slice(0, 8);
  // A shared ES cluster needs a separate namespace even for read/write aliases.
  return {
    topic: 'se.' + run + '.products', dlt: 'se.' + run + '.dlt',
    group: 'indexer.' + run, replay: 'indexer-v2.' + run,
    v1: run + '-products_v1', v2: run + '-products_v2',
    read: run + '-products-read', write: run + '-products-write',
  };
}

export interface Product {
  title: string; description: string; sku: string; priceCents: number; tags: string[]; status: 'active' | 'deleted';
}
export interface Change {
  type: 'product.upserted' | 'product.deleted';
  productId: string; shop: string; version: number; data: Product;
}
export interface Envelope extends Change { eventId: string; occurredAt: string }
export interface Doc extends Product { shop: string; productId: string; version: number }

function keys(o: object, exact: string) {
  return !!o && Object.keys(o).sort().join(' ') === exact;
}
function str(s: string, length: number) {
  return typeof s === 'string' && s.length > 0 && s.length <= length;
}
export function parse(body: Change[]): Envelope[] {
  if (!Array.isArray(body) || !body.length || body.length > 1000) throw new BadRequestException();
  return body.map(c => {
    const p = c?.data;
    if (!keys(c, 'data productId shop type version') ||
        !['product.upserted', 'product.deleted'].includes(c.type) ||
        !str(c.productId, 64) || !/^[a-zA-Z0-9_-]+$/.test(c.productId) ||
        !str(c.shop, 80) || !/^[a-z0-9-]+\.myshopify\.com$/.test(c.shop) ||
        !Number.isSafeInteger(c.version) || c.version < 1 ||
        !keys(p, 'description priceCents sku status tags title') ||
        !str(p.title, 128) || !str(p.description, 512) || !str(p.sku, 64) ||
        !Number.isInteger(p.priceCents) || p.priceCents < 0 || p.priceCents > 10_000_000 ||
        !Array.isArray(p.tags) || p.tags.length > 10 || p.tags.some(t => !str(t, 48)) ||
        p.status !== (c.type === 'product.deleted' ? 'deleted' : 'active')) throw new BadRequestException();
    return { ...c, eventId: randomUUID(), occurredAt: new Date().toISOString() };
  });
}

export const enabled = () => process.env.LAB_MODE === 'true';
export async function takeFault(run: string, kind: string, products: string[] = []) {
  if (!enabled()) return;
  const result = await pool.query(`WITH f AS (
    SELECT run_id, fault FROM runs WHERE run_id=$1 AND (fault=$2 OR
      ($2='items' AND split_part(fault, ':', 2) = ANY($3::text[]))) FOR UPDATE
  ) UPDATE runs SET fault=NULL FROM f WHERE runs.run_id=f.run_id RETURNING f.fault`, [run, kind, products]);
  return result.rows[0]?.fault as string | undefined;
}
export async function emit(runId: string, type: string, fields: Record<string, unknown> = {}) {
  const event = { runId, type, ts: new Date().toISOString(), instanceId: process.pid.toString(), ...fields };
  await pool.query(`INSERT INTO run_metrics(run_id, name, value) VALUES($1,$2,1)
    ON CONFLICT (run_id, name) DO UPDATE SET value=run_metrics.value+1
    RETURNING pg_notify('search_trace', $3)`, [runId, type, JSON.stringify(event)]);
}
export async function metrics(runId?: string) {
  const rows = await pool.query(`SELECT name, sum(value)::int value FROM run_metrics
    WHERE ($1::uuid IS NULL OR run_id=$1) GROUP BY name ORDER BY name`, [runId ?? null]);
  return Object.fromEntries(rows.rows.map(row => [row.name, row.value as number]));
}
