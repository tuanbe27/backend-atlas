import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { once } from 'node:events';
import { AddressInfo } from 'node:net';
import { Server, createServer, get as request, IncomingMessage } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import Redis from 'ioredis';
import { GenericContainer, Wait } from 'testcontainers';
import { WebSocket, WebSocketServer } from 'ws';
import { Feed } from '../src/feed';
import { Hub } from '../src/hub';
import { ASSET, Downloads, FILE } from '../src/downloads';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  const errors: unknown[] = [];
  for (const close of cleanups.splice(0).reverse()) {
    try { await close(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'fixture shutdown');
});

export async function until(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() >= deadline) throw Error('Timed out: ' + check);
    await delay(5);
  }
}

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  });
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

@Module({ providers: [Feed, Hub, Downloads] })
class Lab {}

type Options = { capacity?: number; publicProfiles?: boolean; ignoreRanges?: boolean; now?: () => number };

export async function delivery(options: Options = {}) {
  const app = await NestFactory.createApplicationContext(Lab, { logger: false });
  cleanups.push(() => app.close());
  const feed = app.get(Feed);
  const downloads = app.get(Downloads);
  const hub = app.get(Hub);
  feed.capacity = options.capacity ?? 3;
  const server = createServer((req, res) => {
    const target = req.url!;
    switch (target) {
      case '/events': return feed.connect(res, req.headers['last-event-id'] as string | undefined);
      case '/short':
      case '/long': return feed.poll(res, req.headers['if-none-match'], target === '/long');
      case ASSET: return downloads.asset(req, res, !!options.ignoreRanges);
      case '/profile':
        res.setHeader('Cache-Control', options.publicProfiles ? 'public, max-age=60' : 'private, no-store');
        return res.end('profile ' + req.headers['x-user']);
      default:
        if (target.startsWith('/files/')) {
          if (!options.now || !downloads.accepts(target, options.now())) return res.writeHead(403).end();
          return res.end(FILE);
        }
        res.writeHead(404).end();
    }
  });
  const url = await listen(server);
  const ws = new WebSocketServer({ server, perMessageDeflate: false });
  ws.on('connection', socket => hub.join(socket));
  cleanups.push(() => {
    for (const socket of ws.clients) socket.terminate();
    ws.close();
  });
  return { url, feed, downloads, hub };
}

function open(url: string, headers: Record<string, string>) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    request(url, { headers, agent: false }, resolve).on('error', reject);
  });
}

export async function get(url: string, headers: Record<string, string> = {}) {
  const stream = await open(url, headers);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  return { status: stream.statusCode, headers: stream.headers, bytes: body.length, body: body.toString() };
}

export async function openEvents(url: string, cursor?: number) {
  const stream = await open(url + '/events', cursor === undefined ? {} : { 'Last-Event-ID': String(cursor) });
  cleanups.push(() => stream.destroy());
  expect(stream.headers['content-type']).toBe('text/event-stream');
  let content = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => { content += chunk; });
  const complete = () => content.split('\n\n').slice(0, -1).join('\n');
  return {
    stream, body: () => content,
    ids: () => [...complete().matchAll(/^id: (\d+)$/gm)].map(m => Number(m[1])),
    values: () => [...complete().matchAll(/^data: (.*)$/gm)].map(m => m[1]),
  };
}

export async function idleProxy(origin: string, limit: number) {
  let now = 0, last = 0;
  let cut = false;
  let expire: () => void;
  const url = await listen(createServer((_req, res) => {
    const proxy = request(origin + '/events', { agent: false }, upstream => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.flushHeaders();
      upstream.on('data', data => { last = now; res.write(data); });
      res.on('close', () => upstream.destroy());
      expire = () => { cut = true; upstream.destroy(); res.end(); };
    });
    proxy.on('error', () => res.destroy());
  }));
  return { url, cut: () => cut, advanceTo(tick: number) {
    now = tick;
    if (now - last > limit) expire();
  } };
}

export function sharedCache(url: string) {
  let cached: Awaited<ReturnType<typeof get>> | undefined;
  return { async read(user: string) {
    if (cached) return cached;
    const response = await get(url + '/profile', { 'x-user': user });
    const policy = response.headers['cache-control'] ?? '';
    if (policy.includes('public') && !/no-store|private/.test(policy)) cached = response;
    return response;
  } };
}

export async function socket(app: Awaited<ReturnType<typeof delivery>>) {
  const socket = new WebSocket(app.url.replace(/^http:/, 'ws:'));
  cleanups.push(() => socket.terminate());
  await once(socket, 'open');
  await until(() => app.hub.clients.size === 1);
  return socket;
}

class Redis7 extends GenericContainer {
  constructor() {
    super('redis:7-alpine');
    this.withExposedPorts(6379)
      .withResourcesQuota({ cpu: 1, memory: 0.25 })
      .withCommand(['redis-server', '--maxmemory', '64mb', '--maxmemory-policy', 'noeviction'])
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'));
    this.hostConfig.PortBindings = { '6379/tcp': [{ HostIp: '127.0.0.1', HostPort: '0' }] };
    this.hostConfig.PidsLimit = 100;
    this.hostConfig.LogConfig = { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } };
  }
}

export async function redisBus() {
  const redis = await new Redis7().start();
  cleanups.push(() => redis.stop());
  function connect() {
    const client = new Redis({ port: redis.getMappedPort(6379), host: '127.0.0.1', maxRetriesPerRequest: 1 });
    cleanups.push(() => client.disconnect());
    return client;
  }
  const writer = connect();
  return {
    async subscribe(hub: Hub) {
      const reader = connect();
      reader.on('message', (_, data) => hub.broadcast(data));
      await reader.subscribe('updates');
    },
    publish: (value: string) => writer.publish('updates', value),
  };
}
