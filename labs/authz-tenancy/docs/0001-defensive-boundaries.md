# ADR 0001 · Make authorization a server-side boundary

Status: accepted for the local teaching lab. Sources checked 2026-12-15 (UTC+7).

## Context

An object ID can be meaningful in several shops. Even a genuine signed
identity says nothing by itself about permission to issue a refund. The
[OWASP API Security Top 10 (2023)](https://owasp.org/API-Security/editions/2023/en/0x11-t10/)
distinguishes object, property and function authorization from authentication.
Keep them as separate decisions so the failure of one is not mistaken for proof
of the others.

## Decisions and trade-offs

### T1–T3 · Bind a principal, scope a transaction, guard a command

[OWASP Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
calls for explicit permissions checked on each request.
[Nest guards](https://docs.nestjs.com/guards) run before handlers. The
[shop controller](../src/api.ts#L51) authenticates at controller scope, and
refund adds an owner guard. SQL takes shop from verified claims, not input.
The configured shop is an additional trusted boundary. Neither a hidden button
nor knowledge of an order number grants permission.

[PostgreSQL 16 policies](https://www.postgresql.org/docs/16/ddl-rowsecurity.html)
filter rows and check proposed versions. Ordinary table owners normally have
an exception unless FORCE applies; FORCE does not constrain superusers or roles
with BYPASSRLS. We enforce FORCE **and** grant limited columns to a non-owner,
non-superuser runtime role without that attribute. [The transaction helper](../src/tenant.ts)
binds the shop via [set_config with is_local true](https://www.postgresql.org/docs/16/functions-admin.html#FUNCTIONS-ADMIN-SET).
The setting ends with the transaction even on a reused client. A role entitled
to run arbitrary SQL could change this context; RLS is a second check for
application mistakes, not a substitute for parameter binding or trusted code.

### T4–T5 · Trust configuration, not token-selected endpoints

[RFC 7519 §4.1](https://www.rfc-editor.org/rfc/rfc7519.html#section-4.1)
defines issuer, audience and time claims. [RFC 8725 §3](https://www.rfc-editor.org/rfc/rfc8725.html#section-3)
and [OWASP JWT](https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_Cheat_Sheet.html)
support a pinned verification algorithm and context-specific validation.
[This profile](../src/jwt.ts) requires RS256, an RSA signing key of at least
2048 bits, an exact issuer and single audience, expiry, subject, shop and role.
An optional not-before is checked. The key ID can only select a unique entry
from the configured issuer's key set. The [Fetch redirect mode](https://fetch.spec.whatwg.org/#concept-request-redirect-mode)
is manual; no non-200 result or already redirected response supplies a key.
Fetching keys per request simplifies the test but makes issuer availability a
dependency. The mock accepts an abort signal; it is not a real network deadline test.
Use a maintained JOSE implementation and a bounded key-cache policy outside the lab.

### T6 · Authenticate the envelope, then deduplicate

[RFC 2104](https://www.rfc-editor.org/rfc/rfc2104.html) describes message
authentication, not delivery freshness. We sign the timestamp, event ID and
[Nest raw body](https://docs.nestjs.com/faq/raw-body) with a shop-specific key.
[Node crypto](https://nodejs.org/api/crypto.html#cryptotimingsafeequala-b)
requires equal-length inputs for a timing-safe comparison; the surrounding
handler is not claimed to be constant-time. The [receiver](../src/webhook.ts)
also imposes a local ±300-second policy and a database uniqueness constraint.
A delayed valid event can therefore be declined. Exactly-once downstream work
would require a separate design.

### T7–T9 · Pass only the data each boundary needs

- [OWASP Mass Assignment](https://cheatsheetseries.owasp.org/cheatsheets/Mass_Assignment_Cheat_Sheet.html):
  the [profile handler](../src/api.ts#L87) projects only a validated name into
  a fixed UPDATE. That does not revoke an already issued role claim.
- [OWASP SSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html):
  [image policy](../src/image.ts) checks an allowlisted origin, rejects mixed
  DNS classifications, passes an approved pin to the reader and rejects redirects.
  A real transport must classify every address, connect to the validated
  destination without another lookup, preserve TLS identity and bound response size.
  The test double does not prove these properties in a production network.
- [OWASP Logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html):
  [decision logs](../src/audit.ts) contain only event, status and severity.
  This reduces diagnostic detail and does not control what other layers record.
