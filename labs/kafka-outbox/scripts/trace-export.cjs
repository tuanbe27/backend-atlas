const { resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const { readFileSync, readdirSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { assertSafe } = require('../dist/shared/trace');

const dir = resolve(process.env.TRACE_EXPORT_DIR || 'trace-fixtures');
const ids = ['outbox','relay-duplicate','key-ordering','rebalance','poison','compaction'].map(n=>'ko-'+n);
const result = spawnSync(process.execPath,[require.resolve('jest/bin/jest'),'--runInBand'],{
  env:{...process.env,TRACE_EXPORT_DIR:dir},stdio:'inherit',
});
if (result.status !== 0) process.exit(result.status || 1);
const expected=ids.map(id=>id+'.json').sort();
if (JSON.stringify(readdirSync(dir).filter(f=>f.endsWith('.json')).sort()) !== JSON.stringify(expected)) {
  throw new Error('Expected exactly six fixtures');
}
for (const id of ids) {
  const bytes=readFileSync(resolve(dir,id+'.json'));
  assertSafe(bytes.toString('utf8'));
  const trace=JSON.parse(bytes);
  if (trace.fixtureId!==id || !trace.steps.length || !/^[a-f0-9]{40}$/.test(trace.gitSha)
      || !trace.steps.every(s=>s.kafka.topics.length===3 && s.kafka.group.committed.length===3 && s.db && s.metrics)) {
    throw new Error('Incomplete fixture '+id);
  }
  console.log(createHash('sha256').update(bytes).digest('hex')+'  '+id+'.json');
}
