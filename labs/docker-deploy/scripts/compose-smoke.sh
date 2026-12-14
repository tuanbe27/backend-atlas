#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export LAB9_URL="http://$(docker compose port api 3009)"
node <<'NODE'
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const origin = process.env.LAB9_URL;
const runId = randomUUID();
const send = (route, data) => fetch(origin + route, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
});

(async () => {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      if ((await fetch(origin + '/health/ready')).ok) break;
    } catch (error) {
      if (attempt === 59) throw error;
    }
    await pause(500);
  }
  for (const probe of ['live', 'ready']) assert.equal((await fetch(origin + '/health/' + probe)).status, 200);
  assert.equal((await send('/__lab/slow-order', { runId })).status, 404);
  assert.equal((await send('/orders', { runId: 'invalid' })).status, 400);
  assert.equal((await send('/orders', { runId, extra: true })).status, 400);
  const order = await send('/orders', { runId });
  assert.equal(order.status, 200);
  const { orderId } = await order.json();
  const actual = execFileSync('docker', ['compose', 'exec', '-T', 'postgres', 'psql', '-XAt', '-U', 'lab',
    '-d', 'orders', '-c', "SELECT order_id FROM orders WHERE expires_at > now() AND run_id='" + runId + "'"],
    { encoding: 'utf8' }).trim();
  assert.equal(actual, orderId);
  console.log('Lab 9 smoke: live/ready 200, hook 404, invalid 400, persisted order with TTL');
})().catch(error => { console.error(error); process.exitCode = 1; });
NODE
