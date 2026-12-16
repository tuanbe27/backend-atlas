// Assert a real failing Jest run, and distinguish all-genuine red from infrastructure failure.
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lab17-'));
try {
  const report = path.join(root, 'jest.json');
  const run = spawnSync(process.execPath, [
    require.resolve('jest/bin/jest'), '--runInBand', '--json', '--outputFile', report, '--no-color',
  ], { env: { ...process.env, LAB17_BEFORE: '1' }, encoding: 'utf8' });
  process.stdout.write(run.stdout || '');
  process.stderr.write(run.stderr || '');
  assert.equal(run.status, 1, 'expected a genuine failing Jest run');
  const results = JSON.parse(fs.readFileSync(report, 'utf8'));
  assert.equal(results.numFailedTests, 8);
  assert.equal(results.numTotalTests, 8);
  const records = (run.stdout + run.stderr).split('\n')
    .map(line => line.match(/OBSERVED (\{.*\})\s*$/)).filter(Boolean).map(m => JSON.parse(m[1]));
  const checks = {
    O1: r => r.failure.startsWith('OOM ') && r.preserved && r.applicationOutcome === 'cache-miss',
    O2: r => r.refused.failure.startsWith('OOM ') && r.accepted.failure.startsWith('OOM ') && !r.newReadable,
    O3: r => r.without === null && r.withAof === null,
    O4: r => r.statement === 'completed' && !r.disconnected && !r.lockReleased,
    O5: r => r.small.space === 'Disk' && r.large.space === 'Disk',
    O6: r => r.updated.dead > r.initial.dead && r.updated.bytes > r.initial.bytes && r.maintained.dead === r.updated.dead,
    O7: r => !r.short.complete && !r.steady.complete && r.oversized === 200 && r.arrivals === 1,
    O8: r => r.readPorts.join(',') === '8081,8082' && r.chosenPorts.join(',') === '8083,8082',
  };
  for (const [id, check] of Object.entries(checks)) {
    const test = results.testResults.flatMap(s => s.assertionResults).find(t => t.title.startsWith(id + ':'));
    assert.equal(test?.status, 'failed', id);
    assert.match(test.failureMessages.join(' '), /expect\(received\)/, id);
    const row = records.find(r => r.id === id);
    assert.ok(row && check(row), id + ': unexpected red cause');
    console.log(id + ' expected RED verified: ' + JSON.stringify(row));
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
