// Check a real failing Jest run, not an inverted test or a green run with logging.
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lab16-'));
const report = path.join(root, 'jest.json');
const run = spawnSync(process.execPath, [
  require.resolve('jest/bin/jest'), '--runInBand', '--json', '--outputFile', report, '--no-color'
], { env: { ...process.env, LAB16_BEFORE: '1' }, encoding: 'utf8' });
process.stdout.write(run.stdout);
process.stderr.write(run.stderr);
assert.equal(run.status, 1, 'expected a real failed Jest run');
const results = JSON.parse(fs.readFileSync(report, 'utf8'));
assert.equal(results.numFailedTests, 8);
assert.equal(results.numTotalTests, 8);
const records = (run.stdout + run.stderr).split('\n')
  .map(line => line.match(/OBSERVED (\{.*\})\s*$/)).filter(Boolean).map(m => JSON.parse(m[1]));
const checks = {
  R1: r => r.ids.join(',') === '1,4' && r.stale.includes('reset'),
  R2: r => r.silent.cut && r.periodic.cut && !r.periodic.comments,
  R3: r => r.received.join(',') === 'barrier' && r.atPublisher.join(',') === 'local-only,update,barrier',
  R4: r => r.firstCrossing > 262144 && r.peak > r.firstCrossing + 1048576 && r.code === 1000,
  R5: r => r.a === 'profile A' && r.b === r.a && r.conditional === 304 && r.bytes === 0,
  R6: r => r.valid === 200 && r.expired === 200 && r.changedPath === 403 && r.changedQuery === 403,
  R7: r => r.status === 200 && r.invalid === 200 && r.beyond === 200,
  R8: r => r.plain.bytes > 0 && r.conditional.bytes === r.plain.bytes && r.long.unchanged === 2,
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
