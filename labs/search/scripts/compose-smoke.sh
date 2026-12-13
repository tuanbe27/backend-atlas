#!/usr/bin/env bash
set -euo pipefail
node <<'NODE'
const assert = require('node:assert/strict');
async function call(path, body) {
  const res = await fetch('http://127.0.0.1:3007' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw Error(path + ' status ' + res.status + ': ' + await res.text());
  return res.json();
}
(async () => {
  await call('/health');
  const { runId } = await call('/runs', {});
  const path = '/runs/' + runId;
  await call(path + '/products', [{
    type: 'product.upserted', productId: 'demo', shop: 'demo.myshopify.com', version: 1,
    data: { title: 'Áo thun cotton', sku: 'SKU-001', description: 'Cotton', priceCents: 1500,
      tags: ['blue'], status: 'active' },
  }]);
  const found = await call(path + '/search?q=ao%20thun&shop=demo.myshopify.com&tag=blue');
  assert.equal(found[0].productId, 'demo');
  const aliases = await call(path + '/reindex', {});
  assert.equal(aliases.read, aliases.write);
  assert.match(aliases.read, /products_v2$/);
  const state = await call(path + '/state');
  assert.equal(state.es.indices[1].count, 1);
  assert.equal(state.lag, 0);
  console.log('compose-smoke PASS', { runId, aliases, lag: state.lag, hits: found.length });
})().catch(e => { console.error(e); process.exitCode = 1; });
NODE
