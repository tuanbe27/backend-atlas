import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { fixture } from './fixture';

type Lab = Awaited<ReturnType<typeof fixture>>;
type Point =
  | { type: 'wait_result'; case: 'unbounded' | 'bounded-pending' | 'bounded-aborted'; held: number; statuses: number[] }
  | { type: 'deadline_result'; case: 'fits' | 'second-expired' | 'first-expired'; status: number; timeouts: number[] }
  | { type: 'budget_result'; case: 'stacked' | 'single-layer'; requests: number; retries: number }
  | { type: 'retry_result'; case: 'seconds' | 'date' | 'too-late'; status: number; retryAfter: string; waitMs: number; attempts: number }
  | { type: 'breaker_result'; case: 'initial' | 'sample' | 'opened' | 'blocked' | 'probe' | 'probe-busy' | 'failed'
      | 'probing-again' | 'recovered' | 'normal'; status: number | null }
  | { type: 'pool_result'; case: 'shared-b' | 'isolated-a' | 'isolated-b' | 'released-a'; status: number }
  | { type: 'shed_result'; case: 'fifo' | 'bounded'; p99: number; rejected: number; status: number | null }
  | { type: 'fallback_result'; case: 'cold' | 'fresh' | 'cached' | 'unauthorized' | 'paid' | 'unconfirmed';
      status: number; stale: boolean | null };

const groups = {
  'rs-deadline': ['R1', 'R2'],
  'rs-retry-storm': ['R3', 'R4'],
  'rs-breaker': ['R5'],
  'rs-isolation': ['R6', 'R7', 'R8'],
};

// No timers, extra requests or fixture mutations. Each sample holds only scalars
// and copied numeric lists; never serialize a request, reply or service object.
export function recorder(dir: string) {
  const runId = randomUUID();
  const tests = new Map<string, { name: string; file: string }>();
  const steps = new Map<string, object[]>();
  function start(lab: Lab, name: string) {
    const testId = name.split(' ')[0];
    const startMs = lab.clock.now();
    const samples: object[] = [];
    tests.set(testId, { name, file: 'labs/resilience/test/resilience.integration.test.ts' });
    steps.set(testId, samples);
    function take(point: Point) {
      samples.push({
        event: { ts: new Date().toISOString(), runId, testId,
          clockMs: lab.clock.now() - startMs, upstreamCalls: lab.calls.length,
          breaker: lab.service.breaker.state, ...point },
        db: {},
      });
    }
    return {
      take,
      deadline(label: 'fits' | 'second-expired' | 'first-expired', from: number, status: number) {
        const timeouts = lab.calls.slice(from).map(call => Number(call.timeout));
        take({ type: 'deadline_result', case: label, timeouts, status });
      },
      budget(label: 'stacked' | 'single-layer') {
        const { requests, retries } = lab.service.budget;
        take({ type: 'budget_result', case: label, requests, retries });
      },
      retry(label: 'seconds' | 'date' | 'too-late', from: number, status: number) {
        const calls = lab.calls.slice(from);
        const retryAfter = calls[0].retryAfter;
        if (!retryAfter) throw new Error('Missing Retry-After observation: ' + label);
        take({ type: 'retry_result', case: label, status, retryAfter, attempts: calls.length,
          waitMs: calls.at(-1)!.at - calls[0].at });
      },
      fallback(label: 'cold' | 'fresh' | 'cached' | 'unauthorized' | 'paid' | 'unconfirmed',
        result: { status: number; stale?: boolean }) {
        take({ type: 'fallback_result', case: label, status: result.status, stale: result.stale ?? null });
      },
    };
  }

  function save() {
    const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const ciRunUrl = process.env.GITHUB_RUN_ID
      ? 'https://github.com/tuanbe27/backend-atlas/actions/runs/' + process.env.GITHUB_RUN_ID : null;
    mkdirSync(dir, { recursive: true });
    for (const [fixtureId, ids] of Object.entries(groups)) {
      if (!ids.every(id => steps.get(id)?.length)) throw new Error('Missing samples: ' + fixtureId);
      const contributors = ids.map(id => tests.get(id)!);
      const trace = {
        schemaVersion: 1, lab: 'resilience', fixtureId, gitSha, ciRunUrl, runId,
        test: contributors[0], tests: contributors,
        snapshotTiming: 'synchronous test snapshots; virtual clock and counters reset per test',
        recordedAt: new Date().toISOString(), steps: ids.flatMap(id => steps.get(id)!),
      };
      writeFileSync(join(dir, fixtureId + '.json'), JSON.stringify(trace, null, 2) + '\n');
    }
  }
  return { start, save };
}
