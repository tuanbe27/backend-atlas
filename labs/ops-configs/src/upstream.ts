import { fork } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const log = '/tmp/atlas-ops-requests.jsonl';
const port = Number(process.argv[2] || '8082');
const isPrimary = port !== 8082;
const origins = isPrimary ? [] : [8081, 8083, 8085].map(childPort => fork(__filename, [String(childPort)]));
const ready = Promise.all(origins.map(child => new Promise<void>((resolve, reject) => {
  child.once('message', () => resolve());
  child.once('error', reject);
})));

const server = createServer(async (req, res) => {
  const route = req.url!;
  if (route === '/health') {
    await ready;
    res.end('ready');
    return;
  }
  if (route === '/stats') {
    const report = existsSync(log) ? readFileSync(log, 'utf8').trim() : '';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(report ? report.split('\n').map(line => JSON.parse(line)) : []));
    return;
  }
  for await (const _chunk of req) { /* Drain the synthetic request body before recording. */ }
  appendFileSync(log, JSON.stringify({ route, method: req.method, port }) + '\n');
  if (isPrimary) process.exit(17); // Real upstream process exits after committing fixture side effect.
  if (route === '/stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: one\n\n');
    const interval = setTimeout(() => res.end('data: two\n\n'), 1200);
    res.once('close', () => clearTimeout(interval));
  } else {
    res.end('backup');
  }
});
server.listen(port, '0.0.0.0', () => process.send?.('ready'));
