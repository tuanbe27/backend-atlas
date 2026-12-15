# Lab 12 · Attacks & Defenses

A client may choose a **value**, but it doesn't get to choose the grammar of a
database query or the file that an application writes. This lab follows that
distinction through a small NestJS 11 app. It runs only on loopback and only
for the lifetime of the test suite.

## Run locally

Use Node 24, npm 11 and Docker. From this directory:

```sh
npm ci
npx tsc --noEmit
npm run build
npm test
```

[The fixture](test/fixture.ts) starts fresh PostgreSQL 16 and MongoDB 7
Testcontainers, seeds fake records, and hands the app read-only database users.
The two directories are temporary. Teardown closes the app and both clients,
stops the containers and removes only the generated fixture directory.
No account, credential or service is needed beyond the local container runtime.
[CI](../../.github/workflows/lab-attacks-defenses.yml) starts a new suite ten
times in succession and stops on the first failed check.

## What this proves

[HTTP integration tests](test/attacks.integration.test.ts) use real Nest routes,
not a simulated router. Rejection checks compare the catalog, identities, upload
listing and revision count against their previous values. [Policy tests](test/policies.test.ts)
inspect dictionary prototypes and consume fixed-window budgets directly.
Each defended test sends a real attack payload. Its negative control removes exactly one
defence, using test-only code in [`test/naive/`](test/naive/index.ts), and shows the same
payload succeeds. This proves each layer is necessary and each test can detect its loss.
Nothing in `src/` imports `test/naive/`. No route, flag or variable runs the naive code.
Controls that need PostgreSQL or MongoDB sit next to their defended test. The rest are in
[`test/negative-control.test.ts`](test/negative-control.test.ts) and need no containers.

| Test | Observable contract | Negative control |
|---|---|---|
| [A1](test/attacks.integration.test.ts#L25) | A category is a bound SQL value, ordering is a server-selected fragment. | [Category concatenated into SQL: `OR` returns every row, `UNION` returns internal costs.](test/attacks.integration.test.ts#L36) |
| [A2](test/attacks.integration.test.ts#L46) | Only published sort keys, directions and filters are accepted. | [Sort key used as an identifier: rows ordered by `internal_cost`; a stacked `DROP` reaches the parser and only the read-only role stops it.](test/attacks.integration.test.ts#L54) |
| [A3](test/attacks.integration.test.ts#L62) | The account and password must both be strings. A seeded account can log in. | [Predicate built from the body: `{ "$ne": null }` matches the account without its password.](test/attacks.integration.test.ts#L73) |
| [A4](test/attacks.integration.test.ts#L79) | Fresh dictionaries keep defaults and nested changes; list-shaped patches fail. | [Naive recursive merge: `__proto__` sets `isAdmin` on `Object.prototype`.](test/negative-control.test.ts#L13) |
| [A5](test/attacks.integration.test.ts#L92) | A bounded slug accepts 48 characters, rejects 49 and rejects spaces. | [Nested quantifier, no length bound: a 41-character input exceeds a 200 ms `vm` timeout.](test/negative-control.test.ts#L25) |
| [A6](test/attacks.integration.test.ts#L103) | A simple text filename resolves inside the fixture. Subdirectories are not accepted. | [`join(root, name)`: `../outside.txt` is read.](test/negative-control.test.ts#L49) |
| [A7](test/attacks.integration.test.ts#L113) | Raw bytes must fit 16 KiB and start with a PNG signature. Only the server names files. | [Trusted name and declared type: a text file is written outside `uploads/`.](test/negative-control.test.ts#L56) |
| [A8](test/attacks.integration.test.ts#L137) | A registered local route gets a 303; unregistered paths fail. No redirect is followed. | [Unchecked `next`: `//evil`, `/\evil` and `https:` URLs resolve to another origin.](test/negative-control.test.ts#L65) |
| [A9](test/attacks.integration.test.ts#L149) | Cookie writes need a trusted Origin and session-bound CSRF value. Bearer writes require explicit authorization. | [Cookie only, no Origin or CSRF check: a cross-site write succeeds.](test/negative-control.test.ts#L83) |
| [A10](test/attacks.integration.test.ts#L171) | Only the configured origin receives CORS permission. The other response is still delivered to Node. | [Origin reflected with credentials: any site gets `Access-Control-Allow-Credentials`.](test/negative-control.test.ts#L91) |
| [A11](test/attacks.integration.test.ts#L185) | Account and address budgets are independent. Two invalid synthetic requests yield the same failure contract. | [No budget, distinct answers: ten guesses all reach the password check and unknown accounts return 404.](test/attacks.integration.test.ts#L213) |
| [A12](test/attacks.integration.test.ts#L221) | JSON retains data. HTML text is encoded under a restrictive CSP. | [Concatenated HTML without CSP: `<script>` is returned as markup.](test/negative-control.test.ts#L102) |

## Known limitations

- One node, synthetic data and benign boundary cases. This is not a penetration
  test, an exploit demonstration, or complete OWASP coverage. No vulnerable
  variants are exercised. The tests do not prove that each layer is necessary.
- A5's five-second ceiling is a coarse stall check for three local requests
  plus database snapshots. The deterministic checks are the length and format
  boundaries. This isn't a regex benchmark or a worker timeout.
- A11 uses synthetic times for windows. The live failure path always performs
  one lookup and one scrypt derivation, then waits out a 150 ms minimum. A
  5 ms tolerance covers timer rounding. The five-second upper bound leaves room
  for scheduler delays. Equal response shapes and a shared minimum are **not**
  proof of identical timing distributions. The budgets are in-process fixed
  windows, not shared limits, abuse detection or MFA.
- The cookie check accepts one fixture cookie. Tests replay headers manually;
  no browser enforces SameSite, CORS, Secure or CSP here. The session store and
  bearer credential are ephemeral, not a production session lifecycle.
- The downloads directory is owned by the fixture and never changed concurrently.
  Signature checks don't decode or sanitize images. The HTML encoder is for
  text content only, not a URL, script or style context.

See [ADR 0001](docs/0001-defensive-contracts.md) for the rationale and sources.
