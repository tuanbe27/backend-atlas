import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { BSON } from 'mongodb';
import type { start } from './support';

export function recorder(lab: Awaited<ReturnType<typeof start>>, id: string) {
  const dir = process.env.TRACE_EXPORT_DIR;
  const runId = randomUUID();
  const steps: object[] = [];
  return {
    async sample(event: string, evidence: object) {
      if (!dir) return;
      steps.push({ stepIndex: steps.length, event, evidence });
    },
    finish() {
      if (!dir) return;
      const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const ciRunUrl = process.env.GITHUB_ACTIONS
        ? `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
        : null;
      const trace = {
        schemaVersion: 1, lab: 'change-streams', runId, gitSha, ciRunUrl, fixtureId: id,
        test: { name: expect.getState().currentTestName, file: 'labs/change-streams/test/change-streams.integration.test.ts' },
        server: { mongo: lab.server, postgres: lab.sql }, steps,
      };
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, id + '.json'), BSON.EJSON.stringify(trace, null, 2) + '\n');
    },
  };
}
