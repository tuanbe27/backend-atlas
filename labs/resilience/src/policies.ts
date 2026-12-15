import type { Call, Clock, Reply } from './transport';
import { unavailable } from './transport';

export class RetryBudget {
  requests = 0;
  retries = 0;
  private credits = 0;

  recordRequest() {
    this.requests++;
    // Ten original requests fund one retry. Bank at most two retries.
    this.credits = Math.min(20, this.credits + 1);
  }

  spend() {
    if (this.credits < 10) return false;
    this.credits -= 10;
    this.retries++;
    return true;
  }
}

export function delayFor(call: Call, reply: Reply, attempt: number, now: number) {
  if (call.method === 'POST' && !call.key?.trim()) return;
  if (![0, 429, 503].includes(reply.status)) return;
  const value = reply.retryAfter;
  if (reply.status === 429 && !value) return;
  if (!value) return 50 * 2 ** (attempt - 1);

  if (/^\d+$/.test(value)) {
    const ms = Number(value) * 1000;
    return Number.isSafeInteger(ms) ? ms : undefined;
  }
  // Accept canonical IMF-fixdate, not Date.parse's other permissive formats.
  const date = Date.parse(value);
  if (Number.isFinite(date) && new Date(date).toUTCString() === value) {
    return Math.max(0, date - now);
  }
}

export class Breaker {
  state: 'closed' | 'open' | 'half-open' = 'closed';
  private probeAt = 0;
  private epoch = 0;
  private window: boolean[] = [];

  constructor(private readonly clock: Clock) {}

  private open() {
    this.epoch++;
    this.state = 'open';
    this.probeAt = this.clock.now() + 1000;
    this.window = [];
  }

  async run(call: () => Promise<Reply>) {
    if (this.state === 'half-open') return unavailable('probe in flight');
    if (this.state === 'open') {
      if (this.clock.now() < this.probeAt) return unavailable('circuit open');
      this.state = 'half-open';
    }
    const epoch = this.epoch;
    const probe = this.state === 'half-open';
    let failed = true;
    try {
      const reply = await call();
      failed = reply.status === 0 || reply.status >= 500;
      return reply;
    } finally {
      // An old, slow completion must not act as a recovery probe.
      if (this.epoch === epoch) {
        if (probe) {
          if (failed) this.open();
          else this.state = 'closed';
        } else {
          this.window.push(failed);
          if (this.window.length > 4) this.window.shift();
          if (this.window.length === 4 && this.window.filter(Boolean).length > 2) this.open();
        }
      }
    }
  }
}

// One worker. On completion, transfer the occupied slot directly to the next waiter.
export class Gate {
  private busy = false;
  private readonly queue: (() => void)[] = [];

  constructor(private readonly maxWaiting: number) {}

  async run(call: () => Promise<Reply>) {
    if (this.busy) {
      if (this.queue.length >= this.maxWaiting) return unavailable('busy');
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
