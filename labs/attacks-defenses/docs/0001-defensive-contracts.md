# ADR 0001 · Test the boundary, not an alternate application

**Status:** accepted for Lab 12. **All sources read:** 2026-12-15 (UTC+7).

## Context and decision

[OWASP Top 10:2021](https://owasp.org/Top10/2021/) identifies injection as A03;
[API Security Top 10:2023](https://owasp.org/API-Security/editions/2023/en/0x11-t10/)
includes broken authentication and resource consumption. Use these as a
taxonomy, not a claim that twelve tests cover either list.

Run a Nest HTTP listener on an ephemeral loopback port against two disposable
databases. Application users can only read. Exercise allowed behavior alongside
rejections on synthetic data. Keep the controls visible as TODOs rather than
claiming a comparison we haven't run. No mode switch disables a safeguard.

## Decisions and primary sources

| Boundary | Choice and limitation | Sources |
|---|---|---|
| A1–2 | Bind categories as values. Map identifier and direction choices to fixed SQL fragments. This does not enforce tenant isolation. | [Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Injection_Prevention_Cheat_Sheet.html), [SQL Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html) |
| A3 | Only a validated account string enters a server-built predicate. Compare the supplied password outside MongoDB. Shape checks are not proof of identity. | [NoSQL Security](https://cheatsheetseries.owasp.org/cheatsheets/NoSQL_Security_Cheat_Sheet.html), [MongoDB query predicates](https://www.mongodb.com/docs/manual/reference/operator/query/) |
| A4 | Rebuild nested dictionaries without a prototype and discard reserved keys. The preview is not permission to write arbitrary fields. | [Prototype Pollution Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Prototype_Pollution_Prevention_Cheat_Sheet.html) |
| A5 | Bound length before a simple anchored match without nested repetitions. No general safety claim about other patterns. | [OWASP Input Validation, Regex](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html), [OWASP ReDoS overview](https://owasp.org/www-community/attacks/Regular_expression_Denial_of_Service_-_ReDoS), [Node event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop) |
| A6–7 | Restrict downloads to simple filenames, compare resolved paths, separate uploaded files. Cap raw bytes, check a signature and choose a fresh name. This does not validate image contents or prevent concurrent filesystem changes. | [Node path](https://nodejs.org/api/path.html), [Node fs](https://nodejs.org/api/fs.html), [File Upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) |
| A8 | Only two exact in-app destinations are supported. New routes require an explicit decision. | [Unvalidated Redirects and Forwards](https://cheatsheetseries.owasp.org/cheatsheets/Unvalidated_Redirects_and_Forwards_Cheat_Sheet.html) |
| A9–10 | Check cookie writes independently of CORS. Combine SameSite with Origin and a session-bound token. Limit credentialed cross-origin reads to one origin. CORS is a browser read policy, not authorization. | [CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html), [MDN SameSite](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie), [MDN CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS) |
| A11 | Count account and peer IP independently. Keep failure messages uniform and do comparable password work even when the lookup misses. Neither a fixed window nor a delay is sufficient on its own. | [Credential Stuffing Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Credential_Stuffing_Prevention_Cheat_Sheet.html), [Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) |
| A12 | Serve JSON with its media type. Encode text for the HTML context. CSP provides a separate layer and does not repair missing encoding. | [XSS Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html), [MDN CSP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP) |

## Consequences

A real PostgreSQL query and a real MongoDB lookup remove the need to simulate
driver behavior. The [official MongoDB image](https://hub.docker.com/_/mongo)
initializes with random disposable credentials. [Testcontainers](https://node.testcontainers.org/features/wait-strategies/)
waits for the image's [initialization message](https://github.com/docker-library/mongo/blob/master/docker-entrypoint.sh)
before the driver connects. The suite requires Docker. All timing and resource
limits are choices for this synthetic lab, not production recommendations.
