export interface Clock {
  millisSinceEpoch(): number;
  waitForTick(): Promise<void>;
}

// One serialized producer per machine number. No persistence across restarts.
export class IdSource {
  private last = -1;
  private sequence = 0;
  constructor(private readonly machine: number, private readonly clock: Clock) {
    if (!Number.isInteger(machine) || machine < 0 || machine > 1023) throw new RangeError('machine');
  }

  async next(): Promise<bigint> {
    for (;;) {
      const time = this.clock.millisSinceEpoch();
      if (!Number.isInteger(time) || time < 0 || time >= 2 ** 41) throw new RangeError('epoch');
      if (time < this.last) throw new RangeError('clock rollback');
      if (time !== this.last) {
        this.last = time;
        this.sequence = 0;
      }
      if (this.sequence < 4096) {
        return BigInt(time) << 22n | BigInt(this.machine) << 12n | BigInt(this.sequence++);
      }
      await this.clock.waitForTick();
    }
  }

  async response() {
    return { id: (await this.next()).toString() };
  }
}
