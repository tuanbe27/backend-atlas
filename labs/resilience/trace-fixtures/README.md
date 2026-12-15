# Recorded resilience scenarios

Use the unmodified JSON files in the PR job's `trace-fixtures-resilience`
artifact. Each file gives the recording commit (`gitSha`), `ciRunUrl`, first
`test` and all participating `tests` with their exact source paths and names.
The fixture commit follows the recording commit with no intervening changes
to Lab 13 TypeScript.

| Fixture | Tests | Read the observations |
|---|---|---|
| `rs-deadline.json` | R1 + R2 | Compare held calls with and without cancellation. For each paired request, inspect only the timeout budgets actually received by the server. The last pair can finish before a second call starts. |
| `rs-retry-storm.json` | R3 + R4 | Compare layered retries with the service budget. The stacked control bypasses that budget. R4 samples only the three 429 cases. Read the actual Retry-After response header and virtual gap between attempts. |
| `rs-breaker.json` | R5 | The fifth outcome opens the breaker. Follow the rejected call, held probe, rejected concurrent caller, failed probe and eventual recovery. A null status means no result was sampled at that point. |
| `rs-isolation.json` | R6 + R7 + R8 | Compare shared versus isolated slots, then FIFO versus early rejections. The last six outcomes distinguish fresh or stale recommendations from failures and payment results. |

## Sampling

- Run the existing tests normally with `npm test`. Without `TRACE_EXPORT_DIR`,
  the recorder is not initialized. For a disposable export, use
  `TRACE_EXPORT_DIR=$(mktemp -d) npm run trace:export` here. The run URL is
  null outside Actions. Only the PR artifact is a source for committed files.
- Each step is a synchronous sample at a test checkpoint, not a history of
  every packet. `clockMs` is elapsed time on that test's manual clock;
  `ts` and `recordedAt` are wall-clock metadata, not latency. Each test starts
  over with a fresh clock, breaker and counters. `upstreamCalls` counts HTTP
  requests observed at the loopback server since test start, including controls
  and calls before the first sample. Samples taken immediately after starting
  an asynchronous probe can precede the server seeing that request.
- R1 samples aborted calls after the server closes them. R4 records just the
  Retry-After value, never a header collection. Its `waitMs` is the gap between
  the first and last attempt for that request (zero for one attempt), not a
  measurement of real time. R7 snapshots each burst after completion: `p99`
  uses **successful** requests only, and `status` is the first observed
  rejection or null. R8 uses null when no stale flag was returned.
- No database is involved (`db` is empty). There are no asynchronous database
  snapshots, additional API calls, credentials, request bodies or response
  bodies in the recording. This lab uses a local fixture, not a production
  workload or benchmark.
