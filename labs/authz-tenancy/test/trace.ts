import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withinShop } from '../src/tenant';
import type { database } from './fixture';

type Id = 'az-bola' | 'az-jwt-cases' | 'az-webhook-replay';
type Source = { file: string; name: string };
type Step = { event: Record<string, string | boolean | number>; db: Record<string, unknown[]> };
type Trace = { runId: string; tests: Source[]; steps: Step[] };
type OrderRow = { description: string };
type Flags = { enabled: boolean; forced: boolean };

export class DefenseTrace {
  private readonly traces = new Map<Id, Trace>();
  jwtCase = 'valid';
  deliveryCase?: 'boundary' | 'concurrent' | 'replay';

  constructor(private readonly dir: string, private readonly fixture: Awaited<ReturnType<typeof database>>) {}

  private step(fixtureId: Id, type: string, fields: Step['event']) {
    const name = expect.getState().currentTestName;
    if (!name) throw new Error('No active Jest test');
    const trace: Trace = this.traces.get(fixtureId) ?? { runId: randomUUID(), tests: [], steps: [] };
    this.traces.set(fixtureId, trace);
    if (!trace.tests.some(test => test.name === name)) {
      trace.tests.push({ file: 'labs/authz-tenancy/test/authz.integration.test.ts', name });
    }
    const step: Step = {
      event: { type, ts: new Date().toISOString(), runId: trace.runId, testId: name.split(' ')[0], ...fields },
      db: {},
    };
    trace.steps.push(step);
    return step;
  }

  // No authorization material, request headers, URLs or response bodies cross
  // this boundary. Only the explicit test case labels and measured outcomes do.
  async response(shop: string, status: number, order: string) {
    const testId = expect.getState().currentTestName?.split(' ')[0];
    if (testId === 'T1') {
      const step = this.step('az-bola', 'order_result', { shop, case: order === 'sale' && shop !== 'amber' ? 'other-shop' : order, status });
      step.db.orders = await withinShop(this.fixture.db, shop, async client =>
        (await client.query('SELECT shop_id, id, description, refunded FROM orders ORDER BY id LIMIT 20')).rows);
    } else if (testId === 'T4') {
      this.step('az-jwt-cases', 'jwt_result', { case: this.jwtCase, status });
    } else if (testId === 'T6' && this.deliveryCase) {
      const step = this.step('az-webhook-replay', 'delivery_result', { case: this.deliveryCase, status });
      step.db.receipts = await this.fixture.receiptSnapshot();
    }
  }

  rls(shop: string, flags: Flags, rows: OrderRow[]) {
    const { enabled, forced } = flags;
    const step = this.step('az-bola', 'rls_result', { shop, enabled, forced, visible: rows.length });
    step.db.orders = rows.slice(0, 20).map(({ description }) => ({ description }));
  }

  finish() {
    const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const ciRunUrl = process.env.GITHUB_RUN_ID
      ? 'https://github.com/tuanbe27/backend-atlas/actions/runs/' + process.env.GITHUB_RUN_ID : null;
    mkdirSync(this.dir, { recursive: true });
    for (const [fixtureId, { runId, tests, steps }] of this.traces) {
      const document = {
        schemaVersion: 1, lab: 'authz-tenancy', fixtureId, gitSha, ciRunUrl, runId,
        test: tests[0], tests, snapshotTiming: 'read-after-event-received; scoped fixture snapshots, not an atomic history',
        recordedAt: new Date().toISOString(), steps,
      };
      const bytes = JSON.stringify(document, null, 2) + '\n';
      if (Buffer.byteLength(bytes) >= 210_000) throw new Error(fixtureId + ' exceeds size limit');
      writeFileSync(join(this.dir, fixtureId + '.json'), bytes);
    }
  }
}
