# Lab 13 · Resilience

**Invariant:** a slow or failing dependency gets a bounded share of the
caller's time and resources. A cached recommendation may be useful; a cached
payment success is not evidence about a new charge.

## Run locally

Use Node 24 and npm 11. From `labs/resilience`:

```sh
npm ci
npx tsc --noEmit
npm run build
npm test
npm test -- -t '^R5 '
```

Each test creates a [NestJS 11 service](src/service.ts) and a fresh
[HTTP fixture](test/fixture.ts) on an ephemeral `127.0.0.1` port in the
same process. The fixture can withhold a response, end a socket, advance
virtual time or return a programmed status and headers. It closes all
connections and the Nest context at teardown. No Docker, external endpoint
or credentials are used by the tests. [CI](../../.github/workflows/lab-resilience.yml)
runs all eight tests ten times, stopping on the first failure.

See [recorded scenarios](trace-fixtures/README.md) for the opt-in CI export and virtual-clock semantics.

## What this proves

The service uses a real [HTTP transport](src/transport.ts). The clock is
injected so an upstream that costs 650 ms in a scenario consumes exactly
650 **virtual** milliseconds. The 5 s fixture guard and 15 s Jest limit
bound a stalled test on CI, not the performance of the service.

| Test | Failure and observation | Protected behavior |
|---|---|---|
| [R1](test/resilience.integration.test.ts#L16) | Without cancellation the fixture holds 1, 2, then 3 outstanding requests, even as time advances. | Two bounded calls abort at 1 s and return 504; the server observes both close. |
| [R2](test/resilience.integration.test.ts#L45) | Giving two calls a fresh second each lets work run past the client's deadline. | The second receives 350 ms after 650 ms of work; 351 ms is too late. If the first expires, no second call starts. |
| [R3](test/resilience.integration.test.ts#L65) | Three layers with three attempts each produce 27 observed calls for one failed read. | One retry layer sends 22 calls for 20 originals. Every prefix stays within the 10% retry budget. |
| [R4](test/resilience.integration.test.ts#L88) | A retry can mask a client error or duplicate a write. | No retries for 400/401/409 or unkeyed POST. Retry a socket loss or 503, honor 429 delay/date within the deadline, preserve the same POST key. |
| [R5](test/resilience.integration.test.ts#L141) | A failing dependency would keep receiving calls. | Two failures out of four stay closed; three open the circuit. After 1 s, only one probe enters. Failure reopens it; a later success closes it. |
| [R6](test/resilience.integration.test.ts#L195) | A fills the shared slot; B is rejected. | Separate one-slot pools keep B available and constrain A until its slot is released. |
| [R7](test/resilience.integration.test.ts#L225) | One FIFO worker, 100 requests, 20 ms each: p99 of successes is 1,980 ms. | Four waiting plus one active: 95 immediate 503s and 100 ms p99 among five successes. |
| [R8](test/resilience.integration.test.ts#L250) | Suggestions time out or fail after a previous successful read. | Use the last list with `stale: true` only for transport or 5xx failure. No fallback for an empty cache, 401 or payments. |

R5 prints `closed -> open -> half-open -> open -> half-open -> closed`.
R7 uses nearest-rank p99 of **successful** completions, not a mix of fast
rejections and successes. It checks a broad improvement (more than 4×), the
number shed and the number that reached the server. The expected 19.8×
difference follows from this particular synthetic FIFO workload.

## Known limitations

- One process, fake upstream and virtual times. No real capacity, cross-node
  coordination, TLS handshake or DNS measurements. A and B are logical
  upstreams on separate paths of one fixture. The gates count operations,
  not pooled TCP connections.
- Methods isolate each policy. They do not implement a combined SDK. A
  timeout stops waiting; it cannot roll back work already committed upstream.
  The fixture checks a replayed key, not remote deduplication.
- The budget is per service instance, starts cold and stores at most two
  retries. R4 explicitly pre-funds it to isolate classification. The lab
  omits jitter, distributed budgets and cancellation of queued work.
- The breaker uses four outcomes, not a tuned production window. The cache
  contains one synthetic public list without TTL or per-user separation.
  Real use needs a staleness bound and correct cache scope. A payment error
  must be reconciled, not interpreted as proof that no charge occurred.

See [ADR 0001](docs/0001-bounded-work.md) for policy choices, alternatives and sources.
