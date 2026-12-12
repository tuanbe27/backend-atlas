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

  constructor() {
    this.pub = new Redis(this.config.redisUrl);
  }

  async onApplicationShutdown() {
    this.pub.disconnect();
  }

  publish(runId: string, event: Omit<TraceEvent, 'ts' | 'runId'>): Promise<void> {
    return publishTraceEvent(this.pub, runId, event);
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
