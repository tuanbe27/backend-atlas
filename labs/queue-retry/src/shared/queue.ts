export const ORDERS_QUEUE = 'orders';
export const ORDERS_DLQ = 'orders-dlq';

export interface OrderJobData {
  runId: string;
  orderId: string;
  correlationId: string;
  failMode: string;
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
