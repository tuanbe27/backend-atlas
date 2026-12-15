import { Injectable } from '@nestjs/common';
import { Breaker, delayFor, Gate, RetryBudget } from './policies';
import { Call, Loopback, Reply } from './transport';

@Injectable()
export class Catalog {
  readonly budget = new RetryBudget();
  readonly breaker: Breaker;
  private readonly pools = { A: new Gate(0), B: new Gate(0) };
  private readonly queue = new Gate(4);
  private cached?: string[];

  constructor(private readonly http: Loopback) {
    this.breaker = new Breaker(http.clock);
  }

  read(ms: number) {
    return this.http.send({ path: '/slow' }, ms);
  }

  async pair(ms: number) {
    const until = this.http.clock.now() + ms;
    const first = await this.http.send({ path: '/first' }, ms);
    if (first.status !== 200) return first;
    return this.http.send({ path: '/second' }, until - this.http.clock.now());
  }

  async query(call: Call, ms = 5000): Promise<Reply> {
    const { clock } = this.http;
    const until = clock.now() + ms;
    this.budget.recordRequest();
    for (let attempt = 1; ; attempt++) {
      const reply = await this.http.send(call, until - clock.now());
      if (attempt === 3) return reply;
      const wait = delayFor(call, reply, attempt, clock.now());
      if (wait === undefined || wait >= until - clock.now() || !this.budget.spend()) return reply;
      await clock.sleep(wait);
    }
  }

  protectedRead() {
    return this.breaker.run(() => this.http.send({ path: '/catalog' }, 1000));
  }

  endpoint(name: 'A' | 'B') {
    return this.pools[name].run(() => this.http.send({ path: '/' + name }, 1000));
  }

  search() {
    const until = this.http.clock.now() + 5000;
    return this.queue.run(() => this.http.send({ path: '/search' }, until - this.http.clock.now()));
  }

  async recommendations() {
    const reply = await this.http.send({ path: '/recommendations' }, 1000);
    if (reply.status === 200) {
      const items = JSON.parse(reply.body) as string[];
      this.cached = [...items];
      return { status: 200, items, stale: false };
    }
    if (this.cached && (reply.status === 0 || reply.status >= 500)) {
      return { status: 200, items: [...this.cached], stale: true };
    }
    return reply;
  }

  payment() {
    return this.http.send({ path: '/payment', method: 'POST' }, 1000);
  }
}
