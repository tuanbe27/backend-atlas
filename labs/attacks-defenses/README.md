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
All twelve negative controls are explicit Jest TODOs, **not** passing tests.
Only the defended contracts run. No alternate application mode exists.

| Test | Observable contract | Negative control |
|---|---|---|
| [A1](test/attacks.integration.test.ts#L24) | A category is a bound SQL value, ordering is a server-selected fragment. | A1 TODO |
| [A2](test/attacks.integration.test.ts#L33) | Only published sort keys, directions and filters are accepted. | A2 TODO |
| [A3](test/attacks.integration.test.ts#L42) | The account and password must both be strings. A seeded account can log in. | A3 TODO |
| [A4](test/attacks.integration.test.ts#L53) | Fresh dictionaries keep defaults and nested changes; list-shaped patches fail. | A4 TODO |
| [A5](test/attacks.integration.test.ts#L60) | A bounded slug accepts 48 characters, rejects 49 and rejects spaces. | A5 TODO |
| [A6](test/attacks.integration.test.ts#L70) | A simple text filename resolves inside the fixture. Subdirectories are not accepted. | A6 TODO |
| [A7](test/attacks.integration.test.ts#L78) | Raw bytes must fit 16 KiB and start with a PNG signature. Only the server names files. | A7 TODO |
| [A8](test/attacks.integration.test.ts#L96) | A registered local route gets a 303; unregistered paths fail. No redirect is followed. | A8 TODO |
| [A9](test/attacks.integration.test.ts#L106) | Cookie writes need a trusted Origin and session-bound CSRF value. Bearer writes require explicit authorization. | A9 TODO |
| [A10](test/attacks.integration.test.ts#L128) | Only the configured origin receives CORS permission. The other response is still delivered to Node. | A10 TODO |
| [A11](test/attacks.integration.test.ts#L142) | Account and address budgets are independent. Two invalid synthetic requests yield the same failure contract. | A11 TODO |
| [A12](test/attacks.integration.test.ts#L166) | JSON retains data. HTML text is encoded under a restrictive CSP. | A12 TODO |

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
