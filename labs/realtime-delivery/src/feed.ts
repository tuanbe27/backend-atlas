import { Injectable } from '@nestjs/common';
import { ServerResponse } from 'node:http';

type Item = { id: number; value: string };
const frame = ({ id, value }: Item) =>
  'id: ' + id + '\n' + value.split(/\r\n?|\n/).map(line => 'data: ' + line + '\n').join('') + '\n';

@Injectable()
export class Feed {
  private readonly peers = new Set<ServerResponse>();
  private readonly held = new Map<ServerResponse, number>();
  private readonly history: Item[] = [];
  private current: Item = { id: 0, value: '' };
  private tick = 0;
  capacity = 3;
  connections = 0;

  get openStreams() { return this.peers.size; }
  get retained() { return this.history.length; }
  get waiters() { return this.held.size; }
  get tag() { return '"v' + this.current.id + '"'; }

  connect(res: ServerResponse, cursor?: string) {
    this.connections++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.flushHeaders();
    if (cursor !== undefined) {
      const id = Number(cursor);
      const oldest = this.history[0]?.id ?? this.current.id + 1;
      if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(id) || id < oldest - 1 || id > this.current.id) {
        res.write('event: reset\ndata: reload\n\n');
      } else {
        for (const item of this.history) if (item.id > id) res.write(frame(item));
      }
    }
    // No await between replay and subscription on this single event loop.
    this.peers.add(res);
    res.on('close', () => this.peers.delete(res));
  }

  heartbeat() {
    for (const peer of this.peers) peer.write(': heartbeat\n\n');
  }

  publish(value: string) {
    this.current = { id: this.current.id + 1, value };
    this.history.push(this.current);
    if (this.history.length > this.capacity) this.history.shift();
    for (const peer of this.peers) peer.write(frame(this.current));
    for (const res of this.held.keys()) this.respond(res);
  }

  poll(res: ServerResponse, validator: string | undefined, hold: boolean) {
    if (validator !== this.tag) return this.respond(res);
    if (!hold) return void res.writeHead(304, { ETag: this.tag }).end();
    this.held.set(res, this.tick + 3);
    res.on('close', () => this.held.delete(res));
  }

  advanceTo(tick: number) {
    this.tick = tick;
    for (const [res, deadline] of this.held) {
      if (tick >= deadline) {
        this.held.delete(res);
        res.writeHead(204).end();
      }
    }
  }

  private respond(res: ServerResponse) {
    this.held.delete(res);
    res.writeHead(200, { ETag: this.tag }).end(this.current.value);
  }
}
