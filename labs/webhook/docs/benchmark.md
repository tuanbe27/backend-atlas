# Lab 2: signed webhook acknowledgement latency

Measured 14 December 2026 (UTC+7), source [`cec1cb4`](https://github.com/tuanbe27/backend-atlas/commit/cec1cb4a53c2f2cb3ed024150012a8a1b07405d0). Shared GitHub Codespace: 2 vCPUs (AMD EPYC 7763), 7.8 GiB RAM, Ubuntu 24.04.5 LTS, Docker Engine 29.9.2-2, Compose v5.6.1, Node v24.22.2 on the client. The client and all four services shared the machine. Each Compose service had a 0.5 CPU limit; API, worker and PostgreSQL each had 256 MiB, Redis 128 MiB.

One loopback batch of 20 distinct synthetic orders, four concurrent clients, one run. No live Shopify traffic. POST timing starts after signing the exact body and ends when response headers arrive. Each client waits for the response body before its next request.

At 23:00 UTC on 13 December, the one-minute host load average immediately before the batch was 13.50.

| Metric | Observed |
|---|---:|
| Submission time (including signing and response reads) | 575 ms |
| HTTP latency p50 / p95 | 74 / 325 ms |
| Additional wait for all processed | 520 ms |
| Received / processed / retried / dead-lettered | 20 / 20 / 0 / 0 |

Sorted client latency samples in milliseconds: `34, 38, 44, 50, 56, 60, 65, 69, 69, 71, 74, 81, 93, 97, 98, 141, 152, 208, 298, 325`.

The timer after the final batch response ends when `/metrics` first reports all 20 processed. Polls run immediately and then at 500 ms intervals, so this includes detection lag. The [handler](../src/shared/flow.ts) attempts enqueue before returning: this is not a measurement of the inbox insert alone.

The zero-based sorted indices are `floor(20 × 0.50) = 10` and `floor(20 × 0.95) = 19`, matching [Lab 1](../../queue-retry/docs/benchmark.md). With only 20 observations the reported p95 equals the maximum. A single un-warmed, shared-host batch with very small inputs tests the path, not capacity or reliability under sustained load.

## Reproduce

Run from `labs/webhook` with Node 24, Docker and the default **lab-only** signing key, using a fresh project:

```sh
docker compose -p p232webhook --profile webhook up --build -d --wait --wait-timeout 120
node --input-type=module <<'JS'
import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const api = 'http://127.0.0.1:3002/runs';
const run = await fetch(api, {method: 'POST'});
if (!run.ok) throw Error(String(run.status));
const {runId} = await run.json();
const url = api + '/' + runId;
const latency = [];
const start = Date.now();
await Promise.all(Array.from({length: 4}, async (_, client) => {
  for (let n = client + 1; n <= 20; n += 4) {
    const body = JSON.stringify({id: n, updated_at: '2026-05-01T10:00:00Z', financial_status: 'paid'});
    const headers = {
      'Content-Type': 'application/json',
      'X-Shopify-Hmac-Sha256': createHmac('sha256', 'lab2-secret-current').update(body).digest('base64'),
      'X-Shopify-Webhook-Id': 'bench-' + n,
      'X-Shopify-Topic': 'orders/updated',
    };
    const t = Date.now();
    const response = await fetch(url + '/webhooks/shopify', {method: 'POST', headers, body});
    latency.push(Date.now() - t);
    const result = await response.json();
    if (response.status !== 200 || !result.enqueued) throw Error(JSON.stringify(result));
  }
}));
const end = Date.now();
latency.sort((a, b) => a - b);
for (;;) {
  const metrics = await (await fetch(url + '/metrics')).json();
  if (metrics.processed === 20) {
    console.log({submitMs: end - start, drainMs: Date.now() - end, latency,
      p50: latency[10], p95: latency[19], metrics});
    break;
  }
  if (Date.now() - end > 30000) throw Error(JSON.stringify(metrics));
  await sleep(500);
}
JS
docker compose -p p232webhook --profile webhook down
```
