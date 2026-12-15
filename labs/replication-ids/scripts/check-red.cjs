// Check a real failing Jest run, not an inverted test or a green run with logging.
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lab15-'));
const report = path.join(root, 'jest.json');
const run = spawnSync(process.execPath, [
  require.resolve('jest/bin/jest'), '--runInBand', '--json', '--outputFile', report, '--no-color'
], { env: { ...process.env, LAB15_BEFORE: '1' }, encoding: 'utf8' });
process.stdout.write(run.stdout);
process.stderr.write(run.stderr);
assert.equal(run.status, 1, 'expected a real failed Jest run');
const results = JSON.parse(fs.readFileSync(report, 'utf8'));
assert.equal(results.numFailedTests, 8);
assert.equal(results.numTotalTests, 8);
const records = (run.stdout + run.stderr).split('\n')
  .map(line => line.match(/OBSERVED (\{.*\})\s*$/)).filter(Boolean).map(m => JSON.parse(m[1]));
const checks = {
  D1: r => r.written && !r.stale && !r.served,
  D2: r => !r.immediate.found && r.caughtUp.found && r.fallbacks === 0,
  D3: r => !r.local && !r.visible && r.order.join(',') === 'local-only,synchronized,resume',
  D4: r => r.result === '25006',
  D5: r => r.stale && r.idle.bytes <= 0 && r.behind.bytes > 0,
  D6: r => r.partitions === 1 && r.range[0].n === 4096,
  D7: r => r.version.join('') === '4' && r.random > 0 && r.ordered > 0,
  D8: r => r.actual === r.rounded && BigInt(r.actual) !== BigInt(r.expected),
};
for (const [id, check] of Object.entries(checks)) {
  const test = results.testResults.flatMap(s => s.assertionResults).find(t => t.title.startsWith(id + ':'));
  assert.equal(test?.status, 'failed', id);
  assert.match(test.failureMessages.join(' '), /expect\(received\)/, id);
  const record = records.find(row => row.id === id);
  assert.ok(record && check(record), id + ': unexpected cause');
  console.log(id + ' expected RED verified: ' + JSON.stringify(record));
}
fs.unlinkSync(report);
fs.rmdirSync(root);
