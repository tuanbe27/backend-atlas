# Lab 11 · Authorization & Tenant Isolation

Two shops use the same local order number. The number alone cannot tell the API
which row it is allowed to read. A verified identity supplies that missing scope.
The application applies it to SQL and PostgreSQL applies it again through a policy.

## What this proves

Each test exercises a NestJS HTTP application on a temporary loopback port or
the underlying PostgreSQL 16 transaction. The [fixture](test/fixture.ts) creates
synthetic shops and ephemeral signing keys. Bootstrap uses a test administrator. Only during
[trace export](trace-fixtures/README.md), a separate read-only observer also
uses the test container connection to sample synthetic receipt keys. The API
receives only a restricted database pool.

| Test | Decision and observation |
|---|---|
| [T1](test/authz.integration.test.ts#L40) | Two authenticated shops request the same order ID and receive their own descriptions. An ID that exists only in the other shop returns the same 404 as a missing ID. |
| [T2](test/authz.integration.test.ts#L50) | An unfiltered SELECT sees one shop. Check the actual runtime role and FORCE flags; the pooled connection sees no rows after commit or rollback. |
| [T3](test/authz.integration.test.ts#L70) | A staff refund gets 403 without changing the row. An owner gets 200 and the new state is visible. |
| [T4](test/authz.integration.test.ts#L80) | Accept a signed token for the configured shop. Reject missing credentials, wrong audience, issuer, time, key or signature (401), and a valid identity outside this shop (403). Check the algorithm allowlist at the header boundary. |
| [T5](test/authz.integration.test.ts#L101) | A 302 triggers one key request only. A 503 or a rejected request denies access; a later successful lookup works. |
| [T6](test/authz.integration.test.ts#L123) | Check raw bytes, signed ID, clock window and MAC length. Two submissions with the same ID return one 202 and one 409. |
| [T7](test/authz.integration.test.ts#L147) | Only the display name changes. The role comes from the signed identity. |
| [T8](test/authz.integration.test.ts#L158) | Only an approved HTTPS origin with exclusively public DNS classifications reaches a pinned fake reader. Any redirect is refused. |
| [T9](test/authz.integration.test.ts#L185) | A success and a denial each emit a JSON decision without authorization headers, tokens, email or exception text. |

## Negative controls

A passing defended test could pass for the wrong reason, for example because the
fixture data happen not to overlap. [The controls](test/negative-control.integration.test.ts)
remove or bypass one layer at a time, on the same synthetic data and disposable
database, and show what that layer prevents. They change nothing in `src/`.

| Control | Layer removed or bypassed | What happens without it |
|---|---|---|
| C1 → T1 | Tenant taken from the verified token | A shop chosen by the client reads another shop's order |
| C2 → T2 | Per-transaction `app.shop_id` | With no context nothing is visible; with the wrong context the policy shows that shop's rows. RLS trusts the setting completely |
| C3 → T3 | Server-side role guard | The database grant allows the update, so a staff refund succeeds |
| C4 → T4 | Claim checks (`aud`, `iss`, `exp`, `nbf`, tenant) | Every rejected token still has a valid signature |
| C5 → T5 | Transport that honours `redirect: 'manual'` | A key from the redirected source makes a foreign signer trusted |
| C6 → T6 | Clock window and receipt key | A 301 s old delivery is accepted; a replay carries the same valid MAC |
| C7 → T7 | Field allowlist | Spreading the body over the identity yields `role: owner` |
| C8 → T8 | Destination policy in `imageSize` | The transport itself reads from a private destination |
| C9 → T9 | Minimal audit fields | A logger that serializes headers writes the bearer token |

## Run

Use Node 24, npm 11 and Docker. From this directory:

```sh
npm ci
npx tsc --noEmit
npm run build
npm test
```

The tests create their own database and close it at teardown. No external
identity, signing or image service is needed. [CI](../../.github/workflows/lab-authz-tenancy.yml)
also runs ten fresh suites in sequence, stopping at the first failure.
[The initial contract run](https://github.com/tuanbe27/backend-atlas/actions/runs/49365743276/job/151924794460)
failed all nine tests before the routes and transaction helper existed.
This is **not** a demonstration of data exposure on an insecure build.

Optional: inspect just the migration with a disposable Compose database.
It has no published port. These commands are independent of the test suite.

```sh
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
docker compose up -d --wait
docker compose exec -T postgres psql -U atlas -d atlas_lab11 -c 'TABLE pg_policies'
docker compose down -v
unset POSTGRES_PASSWORD
```

## Known limitations

- One node, synthetic data, no public deployment. Not a penetration test.
- The [RLS migration](migrations/001_tenant.sql) and role checks assume a trusted
  application sets tenant context. Tests do not run a privileged bypass or
  switch protections off. The one-client pool tests reuse, not load capacity.
- JWT validation is deliberately narrow, not a reusable identity provider.
  The key-service adapter is fake. No live timeout, key rotation or revocation.
- The webhook models acceptance, not business processing. Receipt retention is
  the life of the database. A refund is a Boolean, not a payment.
- DNS scope and socket pinning are transport contracts, not real IP parsing or
  network isolation. The image is a byte-count fixture, not a decoded file.
- Only the application decision log is checked, not proxies or external sinks.

See [ADR 0001](docs/0001-defensive-boundaries.md) for trade-offs and sources.
