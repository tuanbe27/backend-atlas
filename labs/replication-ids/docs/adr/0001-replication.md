# 0001 · Compare three independent decisions

Accepted · sources checked 2026-12-16 (Vietnam)

A NestJS application context supplies one read router with two independent pg pools.
Testcontainers creates a disposable Docker network and two official `postgres:16-alpine`
instances. For this isolated fixture only, a random password authenticates the postgres
role with SCRAM, including for replication. No credentials are stored in the repo.
We use a fast streamed base backup, standby.signal and primary_conninfo over the network
alias writer. Verify a hot standby in recovery and an active streaming synchronous sender
before testing. Do not copy the lab superuser arrangement into production.

* [HA trade-offs](https://www.postgresql.org/docs/16/high-availability.html),
  [log shipping and streaming replication](https://www.postgresql.org/docs/16/warm-standby.html),
  [pg_basebackup](https://www.postgresql.org/docs/16/app-pgbasebackup.html).
* [Replication and recovery configuration](https://www.postgresql.org/docs/16/runtime-config-replication.html)
  and [synchronous_commit](https://www.postgresql.org/docs/16/runtime-config-wal.html):
  designate one synchronous standby but default commits to local. Only D3 requests remote_apply
  for its second transaction. A pause/resume handshake is preferable to racing a fixed
  recovery_min_apply_delay. A failed standby could otherwise block a synchronous commit.
* [System administration functions](https://www.postgresql.org/docs/16/functions-admin.html):
  wait for replay pause confirmation; observe write and replay LSN, byte delta and last
  replay time. This assumes one continuous timeline. A later write can move a sampled fence.
  [Error codes](https://www.postgresql.org/docs/16/errcodes-appendix.html) define 25006.
* [Declarative partitioning](https://www.postgresql.org/docs/16/ddl-partitioning.html):
  same tail, two keys. Hashing a single hot shop cannot spread that key.
* [PostgreSQL 16 UUID functions](https://www.postgresql.org/docs/16/functions-uuid.html)
  include gen_random_uuid (v4), not a built-in uuidv7(). [RFC 9562 §5.7](https://www.rfc-editor.org/rfc/rfc9562.html#section-5.7)
  defines the 48-bit millisecond field. The SQL fixture keeps the random v4 suffix
  (including the RFC variant), replacing time and version. [Node crypto.randomUUID](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptorandomuuidoptions)
  is a v4 alternative, not needed for set-based generation.
* [ECMAScript safe integers](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-number.max_safe_integer):
  BigInt internally, decimal JSON strings at the boundary. The bit layout is a lab choice.
