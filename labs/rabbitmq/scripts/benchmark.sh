#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
broker=$(docker compose --profile rabbitmq ps -q rabbit)
test -n "$broker"
docker stats --no-stream --format 'RabbitMQ before: {{.MemUsage}}' "$broker"
node <<'NODE'
const autocannon = require('autocannon');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

(async () => {
  const api = 'http://127.0.0.1:3003/runs';
  const run = await fetch(api, { method: 'POST' });
  if (run.status !== 201) throw Error('Cannot start benchmark');
  const { runId } = await run.json();
  const path = '/runs/' + runId;
  const start = new Map();
  const amount = 100;
  const result = await autocannon({
    url: 'http://127.0.0.1:3003',
    amount, connections: 4, pipelining: 1,
    requests: [{
      method: 'POST',
      path: path + '/notify',
      headers: { 'content-type': 'application/json' },
      setupRequest(request) {
        const messageId = randomUUID();
        request.body = JSON.stringify({ messageId, routingKey:'order.created.email', payload:{} });
        start.set(messageId, Date.now());
        return request;
      },
    }],
  });
  const { errors, non2xx, duration, requests } = result;
  if (errors || non2xx || requests.total !== amount) throw Error('Incomplete HTTP batch');
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const response = await fetch(api + '/' + runId + '/state');
    if (response.ok) {
      const { notifications_sent: rows, metrics } = await response.json();
      if (metrics.acked === amount && rows.length === amount) {
        const elapsed = rows.map(row => Date.parse(row.sent_at) - start.get(row.message_id));
        if (!elapsed.every(t => Number.isFinite(t) && t >= 0)) throw Error('Invalid elapsed time');
        elapsed.sort((a,b) => a-b);
        const percentile = p => elapsed[Math.ceil(amount * p) - 1];
        console.log(JSON.stringify({ amount, duration, reqPerSec:amount/duration,
          errors, non2xx, acked:metrics.acked, p50Ms:percentile(.50), p95Ms:percentile(.95) }));
        return;
      }
    }
    await delay(250);
  }
  throw Error('Timed out waiting for delivery');
})().catch(e=>{ console.error(e); process.exitCode=1; });
NODE
docker stats --no-stream --format 'RabbitMQ after: {{.MemUsage}}' "$broker"
