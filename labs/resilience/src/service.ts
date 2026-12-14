import { Injectable } from '@nestjs/common';
import { Breaker, Gate, RetryBudget } from './policies';
import { Call, Loopback, Reply } from './transport';

@Injectable()
export class Catalog {
  readonly budget = new RetryBudget();
  readonly breaker = new Breaker();
  private readonly shared = new Gate(0);
  private readonly queue = new Gate(4);

  constructor(private readonly http: Loopback) {}

  read(ms: number) {
    return this.http.send({ path: '/slow' });
  }

  async pair(ms: number) {
    const first = await this.http.send({ path: '/first' }, ms);
    if (first.status !== 200) return first;
    return this.http.send({ path: '/second' }, ms);
  }

  async query(call: Call, ms = 5000): Promise<Reply> {
    this.budget.recordRequest();
    for (let attempt = 1; ; attempt++) {
      const reply = await this.http.send(call, ms);
      if (reply.status === 200 || attempt === 3 || !this.budget.spend()) return reply;
    }
  }

  protectedRead() {
    return this.breaker.run(() => this.http.send({ path: '/catalog' }, 1000));
  }

  endpoint(name: 'A' | 'B') {
    return this.shared.run(() => this.http.send({ path: '/' + name }, 1000));
  }

  search() {
    return this.queue.run(() => this.http.send({ path: '/search' }, 5000));
  }

  async recommendations() {
    const reply = await this.http.send({ path: '/recommendations' }, 1000);
    if (reply.status !== 200) return reply;
    return { status: 200, items: JSON.parse(reply.body) as string[], stale: false };
  }

  payment() {
    return this.http.send({ path: '/payment', method: 'POST' }, 1000);
  }
}
