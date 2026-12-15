import 'reflect-metadata';
import { EventEmitter, once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Clock, Loopback } from '../src/transport';
import { Catalog } from '../src/service';

class ManualTime implements Clock {
  private ms = Date.UTC(2026, 0, 1);
  private alarms: { at: number; controller: AbortController }[] = [];
  readonly waits: number[] = [];
  now() { return this.ms; }
  timeout(ms: number) {
    const controller = new AbortController();
    this.alarms.push({ at: this.ms + ms, controller });
    return controller.signal;
  }
  advance(ms: number) {
    this.ms += ms;
    const due = this.alarms.filter(a => a.at <= this.ms);
    this.alarms = this.alarms.filter(a => a.at > this.ms);
    for (const alarm of due) alarm.controller.abort();
  }
  async sleep(ms: number) {
    this.waits.push(ms);
    this.advance(ms);
  }
}

type Plan = {
  status?: number; body?: string; cost?: number; retryAfter?: string;
  mode?: 'hold' | 'close';
};

@Module({})
class FixtureModule {}

export async function fixture() {
  const clock = new ManualTime();
  const calls: { path: string; at: number; timeout?: string; key?: string; method?: string; retryAfter?: string }[] = [];
  const held = new Set<ServerResponse>();
  const events = new EventEmitter();
  const plans: Plan[] = [];
  const server = createServer((req, res) => {
    calls.push({
      path: req.url!, at: clock.now(), method: req.method,
      timeout: req.headers['x-timeout-ms'] as string | undefined,
      key: req.headers['idempotency-key'] as string | undefined,
    });
    const plan = plans.shift() ?? {};
    clock.advance(plan.cost ?? 0);
    if (plan.mode === 'close') {
      res.destroy();
    } else if (plan.mode === 'hold') {
      held.add(res);
      res.once('close', () => {
        held.delete(res);
        events.emit('change');
      });
    } else {
      if (plan.retryAfter) {
        res.setHeader('Retry-After', plan.retryAfter);
        if (process.env.TRACE_EXPORT_DIR) calls.at(-1)!.retryAfter = String(res.getHeader('Retry-After'));
      }
      res.writeHead(plan.status ?? 200);
      res.end(plan.body ?? 'ok');
    }
    events.emit('change');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const http = new Loopback((server.address() as AddressInfo).port, clock);
  const app = await NestFactory.createApplicationContext({
    module: FixtureModule, providers: [Catalog, { provide: Loopback, useValue: http }],
  }, { logger: false, abortOnError: false });

  return {
    service: app.get(Catalog), clock, calls, held, plans, http,
    async waitForHeld(n: number) {
      const signal = AbortSignal.timeout(5000);
      while (held.size !== n) await once(events, 'change', { signal });
    },
    release(status = 200) {
      for (const res of held) { res.writeHead(status); res.end('released'); }
    },
    async close() {
      await app.close();
      const done = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await done;
    },
  };
}
