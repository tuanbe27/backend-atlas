// Require a genuinely failing Jest process plus observed evidence for each exercised fault.
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lab18-'));
try {
  const report = path.join(root, 'jest.json');
  const run = spawnSync(process.execPath, [
    require.resolve('jest/bin/jest'), '--runInBand', '--json', '--outputFile', report, '--no-color',
  ], { env: { ...process.env, LAB18_BEFORE: '1' }, encoding: 'utf8' });
  process.stdout.write(run.stdout || '');
  process.stderr.write(run.stderr || '');
  assert.equal(run.status, 1, 'expected a genuine failing Jest run');
  const results = JSON.parse(fs.readFileSync(report, 'utf8'));
  assert.equal(results.numFailedTests, 7);
  assert.equal(results.numPassedTests, 1);
  assert.equal(results.numTodoTests, 1);
  assert.equal(results.numTotalTests, 9);
  const checks = {
    S1: r => r.login === 200 && r.across === 401,
    S3: r => r.initial === 10 && r.changed === 10 && r.refreshed === 12,
    S4: r => r.concurrent === 2 && r.afterExpiry === 2 && r.successor === 'inserted' && r.resumed === 'inserted',
    S5: r => r.live === 200 && r.ready === 503 && r.failed === 3 && r.healthy.join(',') === '0,1',
    S6: r => r.failures === 3 && r.established.join(',') === '502,502,502' && r.available === 18,
    S7: r => r.uploaded === 200 && r.downloaded === 404,
    S8: r => r.cpu1.completed === 12 && r.cpu3.completed === 12 && r.cpu1.instances === 1 && r.cpu3.instances === 1 && r.db3.completed === 12,
  };
  const records = (run.stdout + run.stderr).split('\n')
    .map(line => line.match(/OBSERVED (\{.*\})\s*$/)).filter(Boolean).map(m => JSON.parse(m[1]));
  for (const [id, check] of Object.entries(checks)) {
    const test = results.testResults.flatMap(s => s.assertionResults).find(t => t.title.startsWith(id + ':'));
    assert.equal(test?.status, 'failed', id);
    assert.match(test.failureMessages.join(' '), /expect\(received\)/, id);
    const row = records.find(r => r.id === id);
    assert.ok(row && check(row), id + ': unexpected red cause');
    console.log(id + ' expected RED verified: ' + JSON.stringify(row));
  }
  console.log('S2: defensive check passed; per-instance baseline remains TODO (not counted as red)');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
