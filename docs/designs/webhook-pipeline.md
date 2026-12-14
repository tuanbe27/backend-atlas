# A Shopify webhook pipeline for 10,000 shops

A support agent sees an order marked **fulfilled**. A minute later a delayed webhook arrives saying **unfulfilled**. Meanwhile the sender retries the notification that originally marked it fulfilled because the HTTP response was lost. What should the agent see, and how many change notifications should the system record?

The order should stay fulfilled. Neither delivery should add another notification. Those answers depend on two different checks: **have we accepted this delivery before**, and **is this order state still current**? This design uses [the webhook lab](../../labs/webhook/README.md) to show the distinction and [the queue lab](../../labs/queue-retry/README.md) to examine what happens when a worker dies between a database commit and a queue acknowledgement.

## Requirements and boundaries

**Functional.** Accept signed `orders/create` and `orders/updated` requests. Maintain a support view of each order: customer email, financial status, fulfillment status, total price, shipping city and support note. Record one database effect for a delivery that changes the current view, none for a duplicate, irrelevant edit or stale update. Let an operator find an accepted delivery, see why it stopped, and replay it without bypassing the same checks.

**Non-functional.** A successful response must mean the request survived the receiving process. Redis downtime should delay the view, not lose the payload. A burst from one shop must not monopolize the worker pool. Aim for p95 acknowledgement below one second and recovery from a fifteen-minute worker outage within thirty minutes of restart. These are proposed targets, not measured guarantees. Protect payloads as customer data: restrict access, avoid raw bodies in logs and expire resolved records according to a retention policy.

**Outside scope.** This is a current-state view, not a ledger of every intermediate transition. There is no global ordering across orders, payment execution, guaranteed email delivery or active-active regional failover. Lab runs supply an isolation key; they do not implement shop installation, access control or a production retention policy.

## Sizing the inbox

**All figures in this section are design assumptions or calculations from them.** They are not Shopify traffic data. Start with a hypothetical workload and ask what would happen if the workers stopped while the receiver kept accepting requests.

1. Assume 10,000 shops and 432 order deliveries per shop per day. That is `10,000 × 432 = 4,320,000` HTTP requests per day, including retries.
2. One day is `24 × 60 × 60 = 86,400` seconds. Mean ingress is `4,320,000 ÷ 86,400 = 50` requests per second.
3. Assume an eightfold peak across the service: `50 × 8 = 400` requests per second. Budget as though every delivery were new. Duplicate requests still consume verification and database time.
4. A fifteen-minute worker outage lasts `15 × 60 = 900` seconds. Sustained peak ingress adds up to `400 × 900 = 360,000` pending deliveries. At an assumed 2,000 bytes per payload, `360,000 × 2,000 = 720,000,000` bytes, or `720,000,000 ÷ 1,000,000 = 720` MB of bodies alone. Add row overhead, indexes, WAL and replicas separately.
5. To drain that backlog in `30 × 60 = 1,800` seconds requires `360,000 ÷ 1,800 = 200` extra completions per second. If peak traffic continues, workers need `400 + 200 = 600` successful completions per second. A pool running at 400 would merely stop the queue growing.

This is a load-test specification, not a worker count. Benchmark with a skewed distribution of shops and hot orders before sizing the pool. A single order still serializes on one database lock. Adding workers cannot make conflicting updates to that order run in parallel safely.

## Follow one request

```mermaid
flowchart TD
    S[Shopify HTTPS POST] --> H{HMAC over raw body}
    H -->|invalid| X[401]
    H -->|valid| I[(PostgreSQL webhook_inbox)]
    I -->|write failed| E[5xx]
    I -->|commit or known delivery| A[Return 200]
    I -->|committed pending rows| D[Dispatcher and sweeper]
    D --> Q[BullMQ on Redis]
    Q --> W[Worker]
    W -->|lock order and compare| P[(Support projection and effect in one transaction)]
    W -->|retry budget exhausted| L[Application DLQ]
    L -->|operator replay by inbox ID| Q
```

The separate acknowledgement and dispatch paths are deliberate. In the proposed service the response need not wait for dispatch. A worker can start before the response reaches Shopify, but neither can precede the commit. [Lab 2's handler](../../labs/webhook/src/shared/flow.ts) actually tries to enqueue before returning, reporting `enqueued: false` on a simulated enqueue failure. That demonstrates durability across failure, not independence from a slow Redis connection.

### 1. Authenticate the bytes, then commit

Capture the exact bytes before parsing. Verify the base64 HMAC-SHA256 signature with the app secret, checking lengths before a constant-time comparison. Re-serializing JSON can change whitespace without changing the object, invalidating a legitimate signature. Accept the previous secret only during rotation. The signature covers the body, not arbitrary routing headers. Resolve the tenant through the installed subscription and validate the routing context rather than treating a shop header alone as authorization. The lab also looks up a run and counts rejected requests before returning 401; a public endpoint should not put that load on its primary database.

Insert the raw payload and routing metadata into `webhook_inbox` with dispatch pending. Return 200 only after commit or confirmation of an existing delivery. If storage fails, return a server error. A fast in-memory acknowledgement would lose work on process death. Synchronous projection would instead make Shopify wait for order locks and worker retries. [Shopify's HTTPS guidance](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries) gives the entire request five seconds. One durable insert buys time to do the rest asynchronously.

### 2. Deduplicate the delivery, not the order

Use a unique key on the installation and `X-Shopify-Webhook-Id`. The lab substitutes `run_id` for the installation in its [schema](../../labs/webhook/migrations/001_init.sql). An insert with conflict handling lets PostgreSQL arbitrate simultaneous requests; a separate lookup followed by an unchecked insert races. On a lost response, the retry finds the committed row and receives 200. The original row remains eligible for dispatch.

An order ID alone would suppress the next legitimate edit. An event ID can correlate separate subscriptions to the same merchant action, but those deliveries can require different handling. A hash of the raw body would also change for unrelated edits. Use delivery identity here and compare the business fields later.

### 3. Dispatch at least once

Put the inbox reference, not another copy of the customer data, in a BullMQ job with a stable ID. Mark the row enqueued only after the queue accepts it. If the dispatcher dies before publishing, the sweeper can retry pending rows. If it dies after publishing but before updating PostgreSQL, another attempt can encounter an existing job. A stable queue ID reduces duplicate work but is not a durable record after the job is removed.

Do not assume a pending-only sweep repairs loss of an already acknowledged Redis job. The [lab sweeper](../../labs/webhook/src/shared/inbox.ts) claims pending rows by marking them enqueued before it publishes, restoring them on a caught error. A process exit between those operations can also strand a row. A production watchdog should separately inspect old, nonterminal inbox rows and re-dispatch missing work under a lease. Alert on the age of the oldest unresolved delivery by shop, not just queue depth. Cap concurrent jobs per shop so a single backlog cannot block smaller tenants. These are proposed operational safeguards beyond the lab's pending-row sweep.

### 4. Serialize writes only where they conflict

A [worker](../../labs/webhook/src/worker/process-webhook.ts) reads the inbox, skips settled work and locks the order inside a PostgreSQL transaction. Use a monotonically increasing source version if available. Here the source supplies `updated_at`. Drop an update strictly older than `source_updated_at`. FIFO alone cannot recover the source order when HTTPS requests arrived out of order.

Compare a hash of the six normalized support fields in a fixed order. If only the browser IP changed, advance the watermark but write no effect. Otherwise update the projection, insert the unique delivery effect and mark the inbox processed in the same transaction. A failure before commit rolls all three back. A crash after commit may cause a stalled job to run again, but cannot create a second database effect for that delivery.

Two different payloads can share a timestamp. The lab admits equal timestamps, so the later writer can win. Never invent a sequence from a random delivery ID. For conflicting ties, flag the order for an authoritative read and recheck the watermark under the lock before applying the result. That reconciliation path is a design recommendation, not an implemented test.

### 5. Make failure observable and replay bounded

Retry transient errors with exponential backoff. For a persistent failure, stop consuming normal retry capacity and park the inbox reference in an application-managed dead-letter queue (DLQ). BullMQ does not provide this separate queue automatically. Dropping poison messages loses evidence; retrying indefinitely makes one bad payload compete with healthy orders.

After fixing the cause, inspect the original record, authorize and audit a replay, and submit the same delivery through the normal worker. Do not edit the payload or bypass the timestamp check. If a newer order state arrived during quarantine, a successful replay can mean a stale skip rather than a new effect. Monitor unresolved database rows as well as the DLQ: moving a Redis job and updating PostgreSQL are not one atomic write.

## Failure evidence

Each link points to the corresponding integration test declaration. Lab 1 uses order effects, Lab 2 uses delivery effects. Neither test suite claims exactly-once external delivery.

| Failure | Observed response | Lab and exact test name |
|---|---|---|
| Signed JSON is re-serialized | 401; no inbox row | 2: [signs the exact raw body (Unicode + spacing) and rejects any re-serialization](../../labs/webhook/src/webhook-pipeline.integration.test.ts#L220) |
| Secret rotation | Current and previous keys pass; an unknown key fails | 2: [accepts CURRENT and PREVIOUS, rejects an unknown secret](../../labs/webhook/src/webhook-pipeline.integration.test.ts#L284) |
| Ten concurrent duplicates | All receive 200, one inbox row and one effect remain | 2: [stores one inbox row and one effect for 10 concurrent identical deliveries](../../labs/webhook/src/webhook-pipeline.integration.test.ts#L334) |
| Database unavailable | A closed pool yields 5xx, not an acknowledgement | 2: [returns 5xx (never 200) when the inbox write fails](../../labs/webhook/src/webhook-pipeline.integration.test.ts#L503) |
| Enqueue fails after persistence | 200 with pending row; a sweep recovers it | 2: [recovers a webhook whose enqueue failed and never answers 200 on a DB error](../../labs/webhook/src/webhook-pipeline.integration.test.ts#L468) |
| Only browser IP changes | Newer watermark, no extra effect | 2: [ignores noise outside the projection and only writes effects on real changes](../../labs/webhook/src/webhook-pipeline.integration.test.ts#L373) |
| An older status arrives last | Order stays fulfilled | 2: [drops a late event whose updated_at is older than the stored watermark](../../labs/webhook/src/webhook-pipeline.integration.test.ts#L427) |
| Worker process exits after commit | Replacement sees a stalled job; one effect remains | 1: [recovers a crash-after-write job with one effect](../../labs/queue-retry/src/worker-lifecycle.integration.test.ts#L174) |
| Simulated poison delivery | No effect in DLQ; one after replay | 2: [retries transient failures and replays a dead-lettered webhook exactly once](../../labs/webhook/src/webhook-pipeline.integration.test.ts#L539) |
| Two redrives race | One completion, one effect, empty DLQ | 1: [redriving concurrently creates one job, one effect and empties the DLQ](../../labs/queue-retry/src/order-flow.integration.test.ts#L357) |

## Measurements and open questions

A shared GitHub Codespace (2 vCPUs on AMD EPYC 7763, 7.8 GiB RAM, Ubuntu 24.04.5, Node 24) ran the Compose stacks one at a time. The client sent one batch per lab: 20 distinct orders, four clients, loopback HTTP. On this small sample the scripts select index 19 for p95, the slowest request. Both links include the exact commands and machine limits.

| Measurement | HTTP p50 / p95 | Batch submission | Additional wait to observe completion | Outcome |
|---|---:|---:|---:|---|
| [Lab 1: BullMQ order enqueue](../../labs/queue-retry/docs/benchmark.md) | 52 / 238 ms | 447 ms | 24 ms | 20 done, no dead orders or request errors |
| [Lab 2: signed webhook](../../labs/webhook/docs/benchmark.md) | 74 / 325 ms | 575 ms | 520 ms | 20 processed, no retries or dead letters |

These are client-side observations, not worker service times. The machine was busy, payloads were small, and completion polling can add up to a polling interval plus request latency. Neither batch establishes the capacity of the proposed dispatcher.

**Not demonstrated:** sustained peak throughput, hot-tenant fairness, recovery in the stated time budget, regional failover or external side effects. Shopify [does not guarantee delivery or ordering](https://shopify.dev/docs/apps/build/webhooks). Reconcile periodically with overlapping update windows, then checkpoint only after every page succeeds. Budget those reads by query cost and shop plan using the [Admin API limits](https://shopify.dev/docs/api/usage/limits). No live store or API quota was exercised. All Shopify documentation linked here was read on 14 December 2026 (UTC+7).
