export const ORDERS_QUEUE = 'orders';
export const ORDERS_DLQ = 'orders-dlq';

export const ORDERS_QUEUE_DEFAULT_JOB_OPTIONS = {
  attempts: 4,
  backoff: { type: 'exponential' as const, delay: 500 },
  removeOnComplete: { count: 100 },
  removeOnFail: { count: 100 },
};

export interface OrderJobData {
  runId: string;
  orderId: string;
  correlationId: string;
  failMode: string;
  error?: string;
}

export interface RedisConnectionOptions {
  host: string;
  port: number;
}

export function redisConnection(redisUrl: string): RedisConnectionOptions {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
  };
}

export type FailModeKind =
  | 'none'
  | 'transient'
  | 'permanent'
  | 'crash-after-write'
  | 'skip-delete'
  | 'throw-after-insert';

export interface ParsedFailMode {
  kind: FailModeKind;
  n?: number;
}

export function parseFailMode(failMode: string | undefined): ParsedFailMode {
  switch (failMode) {
    case undefined:
    case '':
    case 'none':
      return { kind: 'none' };
    case 'permanent':
      return { kind: 'permanent' };
    case 'crash-after-write':
      return { kind: 'crash-after-write' };
    case 'skip-delete':
      return { kind: 'skip-delete' };
    case 'throw-after-insert':
      return { kind: 'throw-after-insert' };
  }

  const match = /^transient:(\d+)$/.exec(failMode ?? '');
  if (match) {
    return { kind: 'transient', n: Number(match[1]) };
  }

  return { kind: 'none' };
}

export function retryDelayMs(
  backoff: { type: string; delay?: number } | number | undefined,
  attemptsMade: number,
): number | undefined {
  if (!backoff) return undefined;
  if (typeof backoff === 'number') return backoff;
  if (backoff.type === 'exponential') {
    return Math.round(Math.pow(2, attemptsMade - 1) * (backoff.delay ?? 0));
  }
  if (backoff.type === 'fixed') {
    return backoff.delay;
  }
  return undefined;
}
