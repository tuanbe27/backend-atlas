const { resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const { readFileSync, readdirSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { assertSafe } = require('../dist/shared/trace');

const dir = resolve(process.env.TRACE_EXPORT_DIR || 'trace-fixtures');
const ids = ['outbox','relay-duplicate','key-ordering','rebalance','poison','compaction'].map(n=>'ko-'+n);
// Only these cases own a recorder. The normal npm test invocation still runs
// all integration cases, including the full (not shortened) workloads.
const cases = '^(fixture ko-outbox:|T3:|T4 fixture:|T6 fixture:|T8:|T9:)';
const result = spawnSync(process.execPath,[require.resolve('jest/bin/jest'),'--runInBand','-t',cases],{
  env:{...process.env,TRACE_EXPORT_DIR:dir},stdio:'inherit',
});
if (result.error) throw result.error;
if (result.signal) throw new Error('Jest export terminated by '+result.signal);
if (result.status !== 0) process.exit(result.status || 1);
const expected=ids.map(id=>id+'.json').sort();
if (JSON.stringify(readdirSync(dir).filter(f=>f.endsWith('.json')).sort()) !== JSON.stringify(expected)) {
  throw new Error('Expected exactly six fixtures');
}
for (const id of ids) {
  const bytes=readFileSync(resolve(dir,id+'.json'));
  if (bytes.length > 2_000_000) throw new Error('Fixture exceeds 2 MB: '+id);
  assertSafe(bytes.toString('utf8'));
  const trace=JSON.parse(bytes);
  if (id==='ko-compaction' && (!trace.snapshotScope || !trace.steps.every(({event, db, dbCounts}) =>
    dbCounts && dbCounts.outboxPending <= dbCounts.outbox && dbCounts.outbox >= db.outbox.length
    && dbCounts.orders >= db.orders.length && db.orders.every(row => row.order_id === event.orderId)
    && db.outbox.every(row => row.event_id === event.eventId)))) {
    throw new Error('Missing or inconsistent compaction scope');
  }
  if (trace.fixtureId!==id || !trace.steps.length || !/^[a-f0-9]{40}$/.test(trace.gitSha)
      || !trace.steps.every(s=>s.kafkaReadAttempts >= 1 && s.kafka.topics.length===3 && s.kafka.group.committed.length===3 && s.db && s.metrics)) {
    throw new Error('Incomplete fixture '+id);
  }
  console.log(createHash('sha256').update(bytes).digest('hex')+'  '+id+'.json');
}
