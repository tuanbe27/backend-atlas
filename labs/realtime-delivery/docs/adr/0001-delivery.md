# 0001 · Separate delivery, recovery and cacheability

Accepted. Official sources consulted 2026-12-16 (Vietnam).

Use NestJS 11 application contexts with independent Feed, Hub and Downloads providers.
Node loopback HTTP streams expose actual bytes and disconnects. Fake clocks advance
only at observable boundaries. No network to external services in the lab.

* [WHATWG Server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html):
  id and Last-Event-ID let a client identify the gap. Comments are not dispatched events.
  Retention, the reload event and its name are lab choices. Existing Atlas Lab 1, 2, 4
  and 8 trace controllers already emit heartbeat comments; they do not implement id-based
  resume. We do not modify them.
* [RFC 6455 §7.4.2](https://www.rfc-editor.org/rfc/rfc6455.html#section-7.4.2):
  4000–4999 are for private use. Here 4008 means slow reader; there is no universal
  interpretation. Choose [ws](https://github.com/websockets/ws/blob/master/doc/ws.md)
  for server sockets, a pausable peer and inspectable bufferedAmount. Its type declarations
  supply the matching TypeScript API. Disable compression to compare payload budgets.
* [Redis Pub/Sub](https://redis.io/docs/latest/develop/pubsub/): ordered messages for
  connected subscribers, at-most-once delivery. Wait for subscribe acknowledgements.
  Use two subscriber connections and a separate publisher. Do not treat this bus as storage.
* [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html) §§8.8.3, 13.1.2, 14, 15.3.7,
  15.4.5 and 15.5.17 define validators, byte ranges and 206, 304 and 416. Use a single
  exact entity-tag per fixture. Invalid range syntax may also be ignored by a server;
  this lab chooses rejection. An unchanged held read times out with 204 by local contract.
* [RFC 9111](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2):
  private excludes shared storage, no-store instructs caches not to store, public
  explicitly permits shared caching. An ETag is not a substitute for these directives.
* [Node 24 crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html): HMAC-SHA256
  over the exact restricted request target, random per-run key and equal-length comparison.
  This sketch is not AWS signing. Compare [S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)
  (access subject to signer permissions and credential lifetime) with
  [CloudFront signed URLs](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-signed-urls.html)
  (signed policy and trusted keys). Neither service is contacted. We deliberately use
  only in-memory bytes rather than attaching an object store.
