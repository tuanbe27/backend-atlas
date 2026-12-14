// Re-run the original pre-fix choices. A failed Docker setup or compilation is
// NOT evidence: require the expected assertion and database observation per test.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, readFileSync } = require('node:fs');

mkdirSync('results', { recursive: true });
const dir = mkdtempSync('results/before-');
const report = dir + '/jest.json';
const run = spawnSync(process.execPath, [
  require.resolve('jest/bin/jest'), '--runInBand', '--json', '--outputFile', report,
], { env: { ...process.env, LAB10_BEFORE: '1', LAB10_OUTPUT: dir }, stdio: 'inherit' });
assert.equal(run.status, 1, 'The unprotected profile must fail');
const data = JSON.parse(readFileSync(report, 'utf8'));
assert.equal(data.numFailedTests, 9);
assert.equal(data.numTotalTests, 9);
const tests = data.testResults.flatMap(suite => suite.assertionResults);
const checks = {
  T1: r => r.corrected.balance === 110,
  T2: r => [r.atomic, r.locked, r.serializable].every(tx => tx.balance === 110),
  T3: r => r.safe.remaining === 0,
  T4: r => r.workers.length === 4 && r.workers.every(result => result === '55P03'),
  T5: r => r.ordered.errors.includes('40P01'),
  T6: r => r.ignore.stored === 8 && r.catchError.stored === 8,
  T7: r => r.composite.nodes.includes('Seq Scan') && !r.composite.indexes.length,
  T8: r => r.available.includes('timeout exceeded'),
  T9: r => r.online.insert === '55P03' && r.online.lock.mode === 'ShareLock',
};
for (const [id, check] of Object.entries(checks)) {
  const result = tests.find(test => test.title.startsWith(id + ':'));
  assert.equal(result?.status, 'failed', id);
  assert.match(result.failureMessages.join(' '), /expect\(received\)/, id);
  const measurements = JSON.parse(readFileSync(dir + '/' + id + '.json', 'utf8'));
  assert.ok(check(measurements), id + ': wrong failure');
  console.log(id + ' expected RED verified');
}
