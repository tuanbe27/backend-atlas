import type { Reply } from './transport';
import { unavailable } from './transport';

export class RetryBudget {
  requests = 0;
  retries = 0;
  recordRequest() { this.requests++; }
  spend() { this.retries++; return true; }
}

export class Breaker {
  state: 'closed' | 'open' | 'half-open' = 'closed';
  run(call: () => Promise<Reply>) { return call(); }
}

export class Gate {
  private busy = false;
  private readonly queue: (() => void)[] = [];

  constructor(private readonly maxWaiting: number) {}

  async run(call: () => Promise<Reply>) {
    if (this.busy) {
      if (this.maxWaiting === 0) return unavailable('busy');
      await new Promise<void>(start => this.queue.push(start));
    }
    this.busy = true;
    try {
      return await call();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.busy = false;
    }
  }
}
