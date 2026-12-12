import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { getConfig } from '../shared/config';
import { publishTraceEvent, TraceEvent, traceChannel } from '../shared/trace';

export interface TraceSubscription {
  close(): Promise<void>;
}

@Injectable()
export class TraceService implements OnApplicationShutdown {
  private readonly config = getConfig();
  private readonly pub: Redis;
  private sseTotal = 0;
  private readonly ssePerIp = new Map<string, number>();

  constructor() {
    this.pub = new Redis(this.config.redisUrl);
  }

  async onApplicationShutdown() {
    this.pub.disconnect();
  }

  publish(runId: string, event: Omit<TraceEvent, 'ts' | 'runId'>): Promise<void> {
    return publishTraceEvent(this.pub, runId, event);
  }

  tryAcquireSse(ip: string): boolean {
    const perIp = this.ssePerIp.get(ip) ?? 0;
    if (this.sseTotal >= this.config.sseMaxTotal || perIp >= this.config.sseMaxPerIp) {
      return false;
    }
    this.sseTotal += 1;
    this.ssePerIp.set(ip, perIp + 1);
    return true;
  }

  releaseSse(ip: string): void {
    const perIp = this.ssePerIp.get(ip) ?? 0;
    this.sseTotal = Math.max(0, this.sseTotal - 1);
    if (perIp <= 1) {
      this.ssePerIp.delete(ip);
    } else {
      this.ssePerIp.set(ip, perIp - 1);
    }
  }

  async subscribe(
    runId: string,
    onEvent: (event: TraceEvent) => void,
  ): Promise<TraceSubscription> {
    const sub = new Redis(this.config.redisUrl);
    const channel = traceChannel(runId);
    sub.on('message', (_ch, message) => {
      onEvent(JSON.parse(message) as TraceEvent);
    });
    await sub.subscribe(channel);

    return {
      close: async () => {
        await sub.unsubscribe(channel).catch(() => undefined);
        sub.disconnect();
      },
    };
  }
}
