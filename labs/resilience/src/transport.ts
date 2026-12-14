import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

export interface Clock {
  now(): number;
  timeout(ms: number): AbortSignal;
  sleep(ms: number): Promise<void>;
}

export const realTime: Clock = {
  now: Date.now,
  timeout: ms => AbortSignal.timeout(ms),
  sleep: ms => sleep(ms),
};

export interface Call {
  path: string;
  method?: 'GET' | 'POST';
  key?: string;
}

export interface Reply {
  status: number;
  body: string;
  retryAfter?: string;
}

export const expired = (): Reply => ({ status: 504, body: 'deadline exceeded' });
export const unavailable = (body: string): Reply => ({ status: 503, body });

export class Loopback {
  constructor(private readonly port: number, readonly clock: Clock = realTime) {}

  send(call: Call, remaining?: number): Promise<Reply> {
    if (remaining !== undefined && remaining <= 0) return Promise.resolve(expired());
    const signal = remaining === undefined ? undefined : this.clock.timeout(remaining);
    const headers: Record<string, string> = {};
    if (remaining !== undefined) headers['X-Timeout-Ms'] = String(remaining);
    if (call.key) headers['Idempotency-Key'] = call.key;

    // One request, no connection reuse or hidden retry. Status 0 is local, not HTTP.
    return new Promise(resolve => {
      const failed = () => resolve(signal?.aborted ? expired() : { status: 0, body: 'connection lost' });
      const req = request({
        host: '127.0.0.1', port: this.port, path: call.path,
        method: call.method ?? 'GET', agent: false, headers, signal,
      }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.once('error', failed);
        res.once('end', () => resolve({
          status: res.statusCode!, body, retryAfter: res.headers['retry-after'],
        }));
      });
      req.once('error', failed);
      req.end();
    });
  }
}
