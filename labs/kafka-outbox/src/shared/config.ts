import { setTimeout as delay } from 'node:timers/promises';
import pino from 'pino';

function number(name: string, fallback: number) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Bad ' + name);
  return Number(value);
}
export const labMode = process.env.LAB_MODE === 'true';
export const config = {
  broker: process.env.KAFKA_BROKER ?? 'kafka:9092',
  instanceId: process.env.INSTANCE_ID ?? 'lab5-api',
  ttl: number('RUN_TTL_MINUTES', 30),
  maxRuns: number('MAX_RUNS', 5),
  maxOrders: number('MAX_ORDERS_PER_RUN', 1000),
  batch: number('RELAY_BATCH', 20),
  standby: number('RELAY_STANDBY_POLL_MS', 200),
  retention: number('OUTBOX_RETENTION_MS', 3600000),
  attempts: number('MAX_ATTEMPTS', 3),
};
export const log = pino({ base: { instanceId: config.instanceId } });
if (!labMode && (process.env.LAB_BUG || process.env.LAB_FAULT)) log.warn('Ignoring fault env: LAB_MODE disabled');
export { delay };
