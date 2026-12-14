# ADR 0001 · Bound work at the caller

**Status:** accepted for Lab 13. **Sources read:** 2026-12-15 (UTC+7).

A catalog page asks for recommendations and can initiate payment. A slow
dependency should neither occupy every slot nor turn an optional read into
a reason to repeat a write. Keep [policies](../src/policies.ts) visible and
exercise them through real HTTP against a disposable in-process upstream.
The following numbers are test inputs, not universal recommendations.

## Time and cancellation

- [Google SRE, Addressing Cascading Failures](https://sre.google/sre-book/addressing-cascading-failures/)
  explains how independent RPC timeouts can keep useless work alive.
  Keep an absolute deadline and subtract elapsed time before each hop,
  retry or queued call. R2 communicates the remainder in a lab-only
  `X-Timeout-Ms` header and also enforces it locally.
- [Node, AbortSignal.timeout](https://nodejs.org/api/globals.html#static-method-abortsignaltimeoutdelay)
  supplies a timed signal. [Node HTTP](https://nodejs.org/api/http.html#httprequestoptions-callback)
  accepts one to abort a live request. R1 uses the same request interface
  with an AbortController driven by a manual clock: real socket cancellation
  without waiting on the wall clock. A timer alone that only stops awaiting
  a promise would leave the request outstanding.
- [AWS, Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)
  connects timeout choice to downstream latency and acceptable false timeouts.
  The one-second budget here illustrates propagation, not measured tuning.

## Retries

AWS's discussion of layered attempts motivates a single retry owner.
In R3, three attempts means the initial call plus at most two retries.
Three independently retrying layers multiply to 27, not nine. The service
uses one layer with a second bound inspired by [Google SRE, Handling
Overload](https://sre.google/sre-book/handling-overload/): one credit per
original, ten credits per retry, cap twenty. This bounds cumulative extra
calls by 10% of originals, **not** a sliding-window rate. During cold start
the first nine originals cannot retry; after sustained success the next
failure can spend up to two retries.

R4 uses 50/100 ms backoff without jitter so the schedule is reproducible.
Independent clients should desynchronize retries. Require a nonempty key
for POST and assume a provider that honors it; a header alone cannot
guarantee an idempotent operation. Retry only transport loss, 503, and
429 with usable guidance. [RFC 6585 §4](https://www.rfc-editor.org/rfc/rfc6585.html#section-4)
makes the header optional on 429; [RFC 9110 §10.2.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3)
defines seconds or an HTTP date. The lab accepts whole seconds and canonical
IMF-fixdate only. On unsupported formats or a wait that exhausts the
deadline, return the original error rather than retry early. The same
guidance is respected when present on 503.

## Isolation and admission

- [Circuit Breaker](https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker):
  fail fast while open, limit half-open traffic and test recovery. R5 uses
  a rolling four-completion window with a strict majority of transport/5xx
  failures. The first arrival after a one-second cooldown gets the only
  probe. Late completions from an earlier window cannot close the circuit.
  A tiny window is deliberately easy to inspect but noisy at low traffic.
  For multiple production integrations needing metrics, audited lifecycle
  and configurable policies, evaluate a maintained implementation such as
  [Opossum](https://github.com/nodeshift/opossum#metrics). It is not installed:
  the small state machine and probe race are what R5 teaches.
- [Bulkhead](https://learn.microsoft.com/en-us/azure/architecture/patterns/bulkhead):
  partition capacity by dependency. In R6, B trades the ability to borrow
  A's unused slot for independence from A's backlog.
- [AWS, Using load shedding to avoid overload](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/):
  reject surplus work before queuing, and keep rejected latency separate
  from useful responses. R7 deliberately sacrifices acceptance for shorter
  waits. The example does not identify a real service's saturation point.

## Fallback boundary

Google SRE's **Handling Overload** describes lower-cost degraded responses.
Here only a successful, replaceable recommendation list is cacheable. R8
never uses it for permission errors, empty-cache failures or payment
acknowledgment. A successful checkout has a stronger correctness contract
than a useful suggestion.
