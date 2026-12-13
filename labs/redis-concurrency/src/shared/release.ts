import type { Redis } from 'ioredis';
import { lua } from './lua';

export async function releaseOwned(redis: Redis, key: string, value: string): Promise<boolean> {
  return Number(await redis.eval(lua('release.lua'), 1, key, value)) === 1;
}
