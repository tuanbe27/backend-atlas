const { resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const { readFileSync, readdirSync } = require('node:fs');
const { createHash } = require('node:crypto');

const dir = resolve(process.env.TRACE_EXPORT_DIR || 'trace-fixtures');
const ids = ['flag-rollout','provider-hmac','refresh-single-flight','refresh-errors','canary','auto-rollback'].map(n => 'sr-'+n);
const result = spawnSync(process.execPath, [require.resolve('jest/bin/jest'), '--runInBand'], {
  env: { ...process.env, TRACE_EXPORT_DIR:dir }, stdio:'inherit',
});
if (result.status !== 0) process.exit(result.status || 1);
if (JSON.stringify(readdirSync(dir).filter(f => f.endsWith('.json')).sort()) !== JSON.stringify(ids.map(id=>id+'.json').sort())) {
  throw new Error('Expected exactly six trace fixtures');
}
for (const id of ids) {
  const bytes=readFileSync(resolve(dir,id+'.json'));
  const trace=JSON.parse(bytes);
  if (trace.fixtureId !== id || !trace.steps.length || !/^[a-f0-9]{40}$/.test(trace.gitSha)
      || /sr_(?:access|legacy|refresh)_[a-f0-9]{32,}|"[^"]*_enc"\s*:/i.test(bytes.toString('utf8'))) {
    throw new Error('Invalid trace fixture: '+id);
  }
  console.log(createHash('sha256').update(bytes).digest('hex')+'  '+id+'.json');
}
