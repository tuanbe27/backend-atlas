import { IncomingMessage, ServerResponse, createServer, request } from 'node:http';
import { AddressInfo } from 'node:net';
import { once } from 'node:events';

export async function roundRobin(origins: Array<string | null>, probe: 'live' | 'ready' | null) {
  let next = 0;
  const dispatch = async (incoming: IncomingMessage, response: ServerResponse) => {
    const start = next++ % origins.length;
    let selected: string | null = null;
    for (let step = 0; step < origins.length; step++) {
      const item = origins[(start + step) % origins.length];
      if (!item) continue;
      if (probe) {
        try {
          const result = await fetch(item + '/' + probe, { signal: AbortSignal.timeout(1800) });
          await result.arrayBuffer();
          if (!result.ok) continue;
        } catch { continue; }
      }
      selected = item;
      break;
    }
    if (!selected) { response.writeHead(503).end(); return; }
    const upstream = request(new URL(incoming.url!, selected), {
      method: incoming.method, headers: incoming.headers, agent: false,
    }, origin => {
      response.writeHead(origin.statusCode!, { ...origin.headers, 'x-lab-upstream': String(origins.indexOf(selected)) });
      origin.pipe(response);
      origin.on('aborted', () => response.destroy());
      origin.on('error', () => response.destroy());
    });
    upstream.on('error', () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    response.on('close', () => upstream.destroy());
    incoming.pipe(upstream);
  };
  const server = createServer((req, res) => {
    void dispatch(req, res).catch(() => { if (res.headersSent) res.destroy(); else res.writeHead(502).end(); });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    close: async () => { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); },
  };
}
