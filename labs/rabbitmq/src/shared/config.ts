import pino from 'pino';

function integer(key: string, defaultValue: number, min: number, max: number) {
  const value = process.env[key] === undefined ? defaultValue : Number(process.env[key]);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('Invalid ' + key);
  return value;
}
function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error('Missing ' + key);
  return value;
}

export const labMode = process.env.LAB_MODE === 'true';
export const log = pino({ level: process.env.LOG_LEVEL || 'info' });
export const config = {
  pg: required('DATABASE_URL'),
  rabbit: required('AMQP_URL'),
  management: required('RABBIT_MANAGEMENT_URL'),
  rabbitUser: required('RABBIT_USERNAME'),
  rabbitPassword: required('RABBIT_PASSWORD'),
  runTtlMinutes: integer('RUN_TTL_MINUTES', 30, 1, 1440),
  maxRuns: integer('MAX_RUNS', 20, 1, 100),
  prefetch: integer('PREFETCH', 1, 0, 500),
  port: integer('PORT', 3003, 0, 65535),
  instanceId: process.env.INSTANCE_ID || 'consumer-a',
};
