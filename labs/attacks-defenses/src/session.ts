import { BadRequestException, HttpException, UnauthorizedException } from '@nestjs/common';
import { scrypt, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Collection } from 'mongodb';
import { record, text } from './policies';

export type Identity = { account: string; salt: string; digest: string };
const derive = promisify(scrypt);
export async function digest(value: string, salt: string): Promise<Buffer> {
  return (await derive(value, salt, 32)) as Buffer;
}

export const windowMs = 60_000;
export const minimumFailureMs = 150;
export const clock = {
  now: () => performance.now(),
  sleep: async (ms: number) => { await delay(ms); },
};

// Independent keys, not a combined (account, IP) bucket. Single process only.
export class Limits {
  private epoch = -1;
  private counts = new Map<string, number>();

  take(account: string, ip: string, now: number): boolean {
    const epoch = Math.floor(now / windowMs);
    if (this.epoch !== epoch) {
      this.counts.clear();
      this.epoch = epoch;
    }
    const name = 'account:' + account;
    const host = 'ip:' + ip;
    if ((this.counts.get(name) ?? 0) >= 3 || (this.counts.get(host) ?? 0) >= 6)
      return false;
    for (const key of [name, host]) this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    return true;
  }
}

export class Login {
  private readonly limits = new Limits();

  constructor(
    private readonly users: Collection<Identity>,
    private readonly placeholder: Identity,
    private readonly time = clock,
  ) {}

  async verify(input: unknown, ip: string) {
    const body = record(input);
    if (!Object.hasOwn(body, 'account') || !Object.hasOwn(body, 'password') ||
        Object.keys(body).length !== 2) throw new BadRequestException();
    const account = text(body.account, 64);
    const password = text(body.password);
    const start = this.time.now();
    if (!this.limits.take(account, ip, start)) throw new HttpException('Please retry later', 429);

    // The server chooses the field. No object from the request is a predicate.
    const match = await this.users.findOne({ account });
    const subject = match ?? this.placeholder;
    const supplied = await digest(password, subject.salt);
    const ok = timingSafeEqual(supplied, Buffer.from(subject.digest, 'hex'));
    if (!ok || !match) {
      const remaining = minimumFailureMs - (this.time.now() - start);
      if (remaining > 0) await this.time.sleep(remaining);
      throw new UnauthorizedException('Invalid credentials');
    }
  }
}
