// Lightweight load generator (Node 24, no external deps).
// Measures enqueue latency (p50/p95), drain time, and errors.
//
// Usage:
//   node loadtest/run.mjs
//   API_URL=http://127.0.0.1:3001 ORDERS=100 CONCURRENCY=10 node loadtest/run.mjs

const API_URL = process.env.API_URL ?? 'http://127.0.0.1:3001';
const ORDERS = Number(process.env.ORDERS ?? 100);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 10);

async function main() {
  const runRes = await fetch(`${API_URL}/runs`, { method: 'POST' });
  if (!runRes.ok) throw new Error(`create run failed: ${runRes.status}`);
  const { runId } = await runRes.json();

  const pending = Array.from({ length: ORDERS }, (_, i) => i);
  const latencies = [];
  let errors = 0;
  const enqueueStartedAt = Date.now();

  async function worker() {
    while (true) {
      const i = pending.shift();
      if (i === undefined) return;
      const t0 = Date.now();
      try {
        const res = await fetch(`${API_URL}/runs/${runId}/orders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderId: `load-${i}` }),
        });
        latencies.push(Date.now() - t0);
        if (!res.ok) errors += 1;
      } catch {
        errors += 1;
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const enqueueMs = Date.now() - enqueueStartedAt;

  const drainStartedAt = Date.now();
  let done = 0;
  let dead = 0;
  while (Date.now() - drainStartedAt < 120_000) {
    const res = await fetch(`${API_URL}/runs/${runId}`);
    const data = await res.json();
    done = data.orders.filter((o) => o.status === 'done').length;
    dead = data.orders.filter((o) => o.status === 'dead').length;
    if (done + dead >= ORDERS) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const drainMs = Date.now() - drainStartedAt;

  latencies.sort((a, b) => a - b);
  const pct = (p) =>
    latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))];

  console.log(
    JSON.stringify(
      {
        apiUrl: API_URL,
        orders: ORDERS,
        concurrency: CONCURRENCY,
        enqueueMs,
        drainMs,
        done,
        dead,
        errors,
        latencyMs: {
          p50: pct(0.5),
          p95: pct(0.95),
          min: latencies[0],
          max: latencies[latencies.length - 1],
        },
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
