# Lab 1: BullMQ enqueue latency

Measured 14 December 2026 (UTC+7), source [`cec1cb4`](https://github.com/tuanbe27/backend-atlas/commit/cec1cb4a53c2f2cb3ed024150012a8a1b07405d0). Shared GitHub Codespace: 2 vCPUs (AMD EPYC 7763), 7.8 GiB RAM, Ubuntu 24.04.5 LTS, Docker Engine 29.9.2-2, Compose v5.6.1, Node v24.22.2 on the client. The client and all four services shared the machine. Each Compose service had a 0.5 CPU limit; API, worker and PostgreSQL each had 256 MiB, Redis 128 MiB.

One loopback batch of 20 distinct orders with four concurrent senders. Twenty fits the [default per-run limit](../src/shared/config.ts). No retries or worker crashes were injected.

At 22:57 UTC on 13 December (05:57 UTC+7 on 14 December), the one-minute host load average immediately before this batch was 12.17.

| Metric | Observed |
|---|---:|
| Total submission time | 447 ms |
| Enqueue latency, min / p50 / p95 / max | 32 / 52 / 238 / 238 ms |
| Time to observe drained backlog after submission | 24 ms |
| Done / dead / request errors | 20 / 0 / 0 |

The [load generator](../loadtest/run.mjs) times each POST until the client receives response headers. It polls order states immediately after submission and every 500 ms until the batch settles. Drain time is the observed wait from the last submission through the successful poll, **not** per-job processing time. With 20 observations, the script takes zero-based indices `floor(20 × 0.50) = 10` and `floor(20 × 0.95) = 19` of sorted samples. The reported p95 is the maximum here.

This short, un-warmed sample includes host contention. It is not a throughput test or a production latency bound.

## Reproduce

Run from `labs/queue-retry` with Node 24 and Docker, using a fresh project:

```sh
docker compose -p p232queue --profile queue up --build -d --wait --wait-timeout 120
ORDERS=20 CONCURRENCY=4 node loadtest/run.mjs
docker compose -p p232queue --profile queue down
```
