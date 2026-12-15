import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const lab = resolve(import.meta.dirname, '../labs/resilience');
const source = 'labs/resilience/test/resilience.integration.test.ts';
const testCode = readFileSync(resolve(import.meta.dirname, '..', source), 'utf8');
const dir = process.env.TRACE_EXPORT_DIR || join(lab, 'trace-fixtures');
const groups = {
  'rs-deadline': ['R1', 'R2'], 'rs-retry-storm': ['R3', 'R4'],
  'rs-breaker': ['R5'], 'rs-isolation': ['R6', 'R7', 'R8'],
};
const cases = {
  R1: ['unbounded', 'unbounded', 'unbounded', 'bounded-pending', 'bounded-aborted'],
  R2: ['fits', 'second-expired', 'first-expired'],
  R3: ['stacked', 'single-layer', 'single-layer', 'single-layer'],
  R4: ['seconds', 'date', 'too-late'],
  R5: ['initial', 'sample', 'sample', 'sample', 'sample', 'opened', 'blocked', 'probe',
    'probe-busy', 'failed', 'probing-again', 'recovered', 'normal'],
  R6: ['shared-b', 'isolated-a', 'isolated-b', 'released-a'],
  R7: ['fifo', 'bounded'],
  R8: ['cold', 'fresh', 'cached', 'unauthorized', 'paid', 'unconfirmed'],
};
const kinds = ['wait', 'deadline', 'budget', 'retry', 'breaker', 'pool', 'shed', 'fallback'];
const int = n => Number.isSafeInteger(n) && n >= 0;

test('Lab 13: four scoped, source-linked fixtures with per-test clocks and counters', () => {
  assert.deepEqual(readdirSync(dir).filter(p => p.endsWith('.json')).sort(),
    Object.keys(groups).map(id => id + '.json').sort());
  for (const [id, tests] of Object.entries(groups)) {
    const bytes = readFileSync(join(dir, id + '.json'));
    assert.ok(bytes.length < 210_000, id);
    assert.doesNotMatch(bytes.toString(), /Bearer |"authorization"|"cookie"|"token"|"secret"|"password"|"body"|"key"|"headers"/i);
    const trace = JSON.parse(bytes);
    assert.equal(trace.schemaVersion, 1);
    assert.equal(trace.lab, 'resilience');
    assert.equal(trace.fixtureId, id);
    assert.match(trace.gitSha, /^[a-f\d]{40}$/);
    assert.match(trace.ciRunUrl, /^https:\/\/github\.com\/tuanbe27\/backend-atlas\/actions\/runs\/\d+$/);
    if (process.env.TRACE_EXPORT_DIR) {
      assert.equal(trace.gitSha, process.env.RECORDING_SHA);
      assert.equal(trace.ciRunUrl, 'https://github.com/tuanbe27/backend-atlas/actions/runs/' + process.env.GITHUB_RUN_ID);
    }
    assert.deepEqual(trace.test, trace.tests[0]);
    assert.deepEqual(trace.tests.map(t => t.name.split(' ')[0]), tests);
    for (const t of trace.tests) {
      assert.equal(t.file, source);
      assert.ok(testCode.includes("it('" + t.name + "',"));
    }
    const events = trace.steps.map(step => step.event);
    assert.deepEqual(events.map(e => [e.testId, e.case]),
      tests.flatMap(r => cases[r].map(label => [r, label])));
    for (const [i, { event, db }] of trace.steps.entries()) {
      assert.deepEqual(db, {});
      assert.equal(event.type, kinds[Number(event.testId[1]) - 1] + '_result');
      assert.equal(event.runId, trace.runId);
      assert.ok(Number.isFinite(Date.parse(event.ts)));
      assert.ok(['closed', 'open', 'half-open'].includes(event.breaker));
      assert.ok(int(event.clockMs) && int(event.upstreamCalls));
      const prev = events[i - 1];
      if (prev?.testId === event.testId) {
        assert.ok(event.clockMs >= prev.clockMs && event.upstreamCalls >= prev.upstreamCalls);
      }
    }
    console.log(id, events.length, 'steps', bytes.length, 'bytes', createHash('sha256').update(bytes).digest('hex'));
  }
});

// Track the missing scenarios separately from the existing Lab 12 test suite.
// No replacement data or recordings are included for these cases.
for (const id of ['at-sql-injection', 'at-nosql-login', 'at-files', 'at-browser']) {
  test.todo('Lab 12 fixture contract: ' + id);
}
