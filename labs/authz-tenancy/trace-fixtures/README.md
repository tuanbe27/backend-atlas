# Recorded authorization and tenant isolation scenarios

The source is the PR job's `trace-fixtures-authz-tenancy` artifact. Use the unmodified JSON from CI, not a local run. Each file identifies its recording `gitSha`, `ciRunUrl`, first `test` and all contributing `tests` with exact names and source paths. The fixture commit follows the recording commit without intermediate TypeScript changes.

| Fixture | Test | Evidence |
|---|---|---|
| `az-bola.json` | T1 + T2 | The same local ID resolves within each shop; a missing ID returns 404 in each. An unfiltered read under the restricted role returns only the scoped description; the test also reads the RLS flags. |
| `az-jwt-cases.json` | T4 | A label and the HTTP status of each existing request. The separate header predicate is not an HTTP exchange and has no invented status. |
| `az-webhook-replay.json` | T6 | An independent boundary case, two concurrent responses for one delivery and a later repeat. The pair may arrive in either order. |

T1 does not request an ID that exists exclusively in a different tenant. Do not interpret either missing-ID response as evidence of that specific 404. T2 reuses the rows and flags observed by the existing transaction.

The recorder only visits the defended suite. It never exports tokens, signatures, request or response bodies, headers or key material. Order snapshots are scoped reads under the runtime role. The separate test-only observer reads only synthetic receipt keys from the disposable database in read-only mode; the API's role retains its original permissions. No business rows are needed for the token decision, so those steps carry an empty `db`. Tables are capped at 20 rows. Database reads after responses are asynchronous, not atomic: concurrent outcomes may already share a committed receipt. Do not infer commit order from a snapshot.

With Docker and dependencies installed, use `TRACE_EXPORT_DIR=$(mktemp -d) npm run trace:export` from the lab directory. This produces new times and IDs; outside CI the run URL is null. Without the variable, normal tests do not export anything.
