# Lab 16 · Realtime Delivery

Run with Node 24 and local Docker. All HTTP and WebSocket listeners bind to 127.0.0.1.
R3 uses an ephemeral Redis 7 container on that same interface.

    npm ci
    npm run build
    npm run test:red
    npm test

The [control wrapper](scripts/check-red.cjs) requires the same eight Jest tests to fail
for the expected observations, not just any nonzero exit. CI then runs the repaired
configuration and separately repeats the suite ten times with a fresh container each time.
See [tests](test/delivery.integration.test.ts), [transport fixtures](test/fixtures.ts) and
[decision and sources](docs/adr/0001-delivery.md).

## What this proves

| Case | Failure → repair |
|---|---|
| R1 | Disconnect after event 1, publish 2 and 3, reconnect with Last-Event-ID, receive through 4. Without retention the gap is lost; a three-item buffer replays it exactly. An older cursor gets an explicit reset requiring a full read. |
| R2 | Five simulated seconds of permitted silence. The proxy closes an idle stream on the next check after the deadline. Comments every two ticks keep the other one alive for an actual subsequent payload. |
| R3 | Two Nest instances, a socket on A, a publisher on B. In-memory fan-out never crosses instances. Both subscribe to Redis before publishing. A final marker on the same ordered channel and socket bounds the negative observation. |
| R4 | A paused ws reader lets queued bytes grow. Stop enqueueing above 256 KiB and close with private application code 4008. A frame can cross the threshold; the next send enforces it. Observe bufferedAmount, not process RAM. |
| R5 | A shared cache keyed only by URL serves one synthetic profile twice when marked public. Use private, no-store; use a hashed URL and public max-age for static bytes. A matching If-None-Match returns 304 and zero payload bytes. |
| R6 | Sign a simulated file path, parameters and expiry with a per-run HMAC key. Verify using current simulated time, not time frozen at issuance. No real object storage. |
| R7 | Compare ignoring Range with a single byte range, inclusive end, suffix and open end; return 416 for an invalid or unsatisfiable slice under this policy. |
| R8 | Read an initial value plus two changes over ten fake ticks. Conditional GET reduces bytes, not request count. Held GETs time out after three ticks. SSE uses one request but includes framing bytes. |

## Known limitations

Loopback only. No external CDN, TLS, real proxy or load balancer. No throughput claim.
Proxy ticks, polling deadlines, load-balancer choices, identities and cache are fixtures.
Counts exclude HTTP headers, transport overhead and handshakes; relationships are for this
trace only. The SSE reader implements the lab's UTF-8 frames, not full browser reconnection.
History is volatile and per process. Redis Pub/Sub is at most once: a disconnected subscriber
can miss messages. For cross-instance recovery, use R1's cursor with a *shared durable*
history or fetch a fresh snapshot. A local buffer alone does not supply that guarantee.

This is not a production HTTP cache, authorization system, or object store. The validator
handles a single exact tag. Ranges cover one in-memory representation, not multipart or
If-Range. A valid signed URL can be reused until expiration. The test caps even the
unbounded sender so the demonstration itself cannot allocate an unlimited backlog.
