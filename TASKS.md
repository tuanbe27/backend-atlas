# TASKS — phiếu việc cho phase 2–5

> Dành cho agent code (bất kỳ model nào). Đọc hết mục 0 trước khi làm. Nguồn sự thật: `ROADMAP.md` (mục 1, 5b, 5d) và `PLAN-public-repos.md`.
> Mỗi phiếu có **Acceptance** — chỉ coi là xong khi đạt hết. Người review sẽ chấm theo mục 9.

## 0. Quy ước bắt buộc

- Quy tắc chung của agent: `coding-agent-playbook/AGENTS.md` (đã cài vào OpenCode). File này bổ sung cho lab; chỗ nào cụ thể hơn thì theo file này. Các dependency liệt kê ở dòng **Stack** (và `@nestjs/throttler`, `ajv`, `class-validator`/`zod`, k6/autocannon) coi như **đã được duyệt**; dependency khác vẫn phải hỏi. Push branch `phase-<n>` và mở PR: hỏi chủ repo trước lần đầu.

- **Stack:** Node 24, TypeScript strict, NestJS 11, BullMQ 5 + ioredis, PostgreSQL 16 (driver `pg`, SQL thuần, migration là file `.sql` đánh số), log JSON bằng `pino` (`nestjs-pino`), test bằng Jest + **Testcontainers** (Postgres, Redis thật — không mock queue/DB trong integration test).
- **Vị trí:** lab 1 nằm trong `labs/queue-retry/` (package npm riêng, có `package-lock.json`). **Không sửa** `apps/api`, `infra/compose.yaml`, `infra/deploy/`, `.github/workflows/api.yml` trừ khi phiếu ghi rõ.
- **Không đụng VPS, secrets, DNS, nginx-proxy-manager.** Không deploy lab lên VPS (sẽ có phiếu riêng do người review làm).
- **Git:** mỗi phase một branch `phase-<n>` tách từ `main`; mỗi phiếu ≥1 commit, message bắt đầu bằng mã phiếu (vd `P2-3: ...`). **Không** thêm dòng `Co-Authored-By`/attribution AI. Không force-push `main`. Mở PR vào `main` khi xong phase, không tự merge.
- **Không bịa:** không viết "sự cố thật", số liệu benchmark hay kinh nghiệm công ty. Số trong bài học mô phỏng phải ghi "minh hoạ".
- **BullMQ ≠ SQS:** BullMQ dùng *lock / stalled job*, không có "visibility timeout", không có DLQ sẵn. Không dùng thuật ngữ SQS cho BullMQ (xem ROADMAP 5b).
- Mọi container lab có `mem_limit`, `cpus`, `pids_limit`, `logging.options.max-size`.
- Lệnh phải chạy được: `npm ci && npm run build && npm test` trong `labs/queue-retry`.

## 1. Mô hình chung của lab 1 (đã chốt — làm theo, không đổi)

- **Run:** mỗi lượt thử có `runId` (UUIDv7 hoặc random UUID). Mọi dữ liệu gắn `run_id`, có TTL dọn.
- **Order job:** `{ runId, orderId, correlationId, failMode }`. `failMode ∈ none | transient:<n> | permanent | crash-after-write`.
  - `transient:n`: n lần đầu ném lỗi, sau đó thành công.
  - `permanent`: luôn ném lỗi.
  - `crash-after-write`: lần đầu ghi side effect xong thì `process.exit(1)` **trước** khi job hoàn tất (chỉ crash 1 lần, đánh dấu bằng Redis key `crash-once:<jobId>`).
- **Side effect** = insert vào bảng `order_effects` (mô phỏng "trừ tiền / gửi email"). **Invariant:** với mỗi `(run_id, order_id)` có **tối đa 1** dòng trong `order_effects`, dù job được giao bao nhiêu lần.
- Queue `orders`: `attempts: 4`, backoff exponential 500 ms (có jitter nếu tự viết), `removeOnComplete`/`removeOnFail` có giới hạn. Queue `orders-dlq` cho job hết attempts.
- **Trace event** (worker và API publish lên Redis channel `trace:<runId>`, API stream ra SSE):
  ```ts
  type TraceEvent = {
    ts: string; runId: string; correlationId: string; jobId?: string; orderId?: string;
    type: 'enqueued'|'started'|'retry_scheduled'|'effect_written'|'effect_duplicate_skipped'
        |'completed'|'failed'|'dead_lettered'|'redriven'|'stalled'|'worker_crashed';
    attempt?: number; durationMs?: number; error?: string;
  };
  ```
  Định nghĩa type này một chỗ (`src/shared/trace.ts`), web sẽ dùng lại cùng tên node/trạng thái.

---

## Phase 2 — một luồng BullMQ chạy thật

### P2-1 Khung package + Compose
- `labs/queue-retry/`: `package.json` (scripts `build`, `start:api`, `start:worker`, `test`, `migrate`), `tsconfig.json`, `src/api/main.ts`, `src/worker/main.ts`, `src/shared/`.
- `labs/queue-retry/compose.yaml`, profile `queue`: `lab1-api` (port 3001), `lab1-worker` (`restart: unless-stopped`), `postgres:16-alpine`, `redis:7-alpine` (`--maxmemory 64mb --maxmemory-policy noeviction`). Dùng network mặc định của project (không đặt tên cố định); nối vào network proxy để ở phiếu deploy. Có healthcheck cho postgres/redis/api; worker `depends_on` healthy.
- Một `Dockerfile` multi-stage non-root dùng chung cho api và worker (khác `CMD`).
- `.env.example`, `README.md` ngắn (cách chạy, cách xoá dữ liệu: `docker compose --profile queue down -v`).
- **Acceptance:** `docker compose -f labs/queue-retry/compose.yaml --profile queue up -d --build` lên đủ 4 service healthy; `GET :3001/health` → `{status:'ok'}`; limits có ở mọi service.

### P2-2 Schema + migration
- `migrations/001_init.sql`: bảng `runs(id, created_at, expires_at)`, `orders(run_id, order_id, status, attempts, last_error, updated_at, PK(run_id, order_id))`, `order_effects(id, run_id, order_id, job_id, created_at, UNIQUE(run_id, order_id))`.
- Script `npm run migrate` chạy các file chưa áp dụng (bảng `schema_migrations`). API chạy migrate khi khởi động.
- **Acceptance:** chạy migrate 2 lần không lỗi; test kiểm tra UNIQUE chặn dòng thứ hai.

### P2-3 Luồng thành công + structured log
- `POST /runs` → tạo run, trả `{ runId }`.
- `POST /runs/:runId/orders` body `{ orderId, failMode? }` → upsert `orders(status='queued')`, enqueue job, trả `{ jobId, correlationId }`. Validate input (class-validator hoặc zod); `orderId` ≤ 64 ký tự.
- Worker: nhận job → trong **một transaction** insert `order_effects` (`ON CONFLICT DO NOTHING`) + cập nhật `orders.status='done'`. Nếu insert không tạo dòng → event `effect_duplicate_skipped`.
- `GET /runs/:runId` → orders + số effect.
- Log JSON mỗi bước có `runId`, `correlationId`, `jobId`, `attempt`, `durationMs`. `correlationId` sinh ở API, đi theo job data.
- **Acceptance:** tạo run + 1 order → trong 2 s `orders.status='done'`, đúng 1 dòng effect; log của API và worker grep được cùng `correlationId`.

### P2-4 Trace events + SSE
- Publish `TraceEvent` ở mọi bước (API: `enqueued`; worker: còn lại). Lắng nghe BullMQ events (`stalled`, `failed`) qua `QueueEvents` để phát `stalled` / `retry_scheduled`.
- `GET /runs/:runId/events` (SSE, `text/event-stream`): stream event của run đó; gửi heartbeat comment mỗi 15 s; đóng khi client ngắt; header `X-Accel-Buffering: no`.
- **Acceptance:** `curl -N :3001/runs/<id>/events` thấy theo thứ tự `enqueued → started → effect_written → completed` khi tạo order.

### P2-5 Test + CI cho lab
- Integration test (Testcontainers Postgres + Redis, khởi động worker trong process test): luồng thành công, assert trạng thái DB cuối và chuỗi event.
- Workflow mới `.github/workflows/lab-queue-retry.yml`: trigger khi đổi `labs/queue-retry/**`; `npm ci`, build, test; Node 24, `actions/checkout@v5`, `actions/setup-node@v5`. Không có job deploy.
- **Acceptance:** CI xanh trên PR; test fail thật nếu bỏ `ON CONFLICT` hoặc bỏ transaction (người review sẽ thử).

---

## Phase 3 — một bài "Học từng bước" (mô phỏng)

### P3-1 Nội dung + định dạng kịch bản
- `content/queue-retry/lessons/why-async.md`: frontmatter `title`, `question` ("Vì sao đưa công việc ra khỏi request?"), `prediction` (câu hỏi dự đoán + 3 lựa chọn + đáp án), `relatedTests` (đường dẫn test P2-5). Thân bài theo khung ROADMAP 1b: Vấn đề → Dự đoán → Chạy từng bước → Gây lỗi → Cách sửa → Trade-off → Câu hỏi phỏng vấn → Code/test.
- `content/queue-retry/lessons/why-async.scenario.json` + `content/_schema/scenario.schema.json` (JSON Schema): `nodes[]` (id, label, kind), `edges[]`, `steps[]` (id, title, narration, activeNodes, activeEdge, state: Record<string,string|number>, metrics?: {label, value, unit, illustrative: true}). Node id trùng tên dùng trong TraceEvent (client, api, queue, worker, db).
- 6–8 bước: request đồng bộ chậm → tách ra queue → API trả 202 nhanh → worker xử lý → ghi DB → hoàn tất.
- Test nhỏ (trong `labs/queue-retry` hoặc script `content/validate`) validate mọi `*.scenario.json` theo schema (dùng `ajv`).
- **Acceptance:** schema validate pass; mọi metric có `illustrative: true`; bài có bước dự đoán; không có số liệu "thật".

### P3-2 Viewer tối thiểu (chỉ làm khi chủ repo đã tạo repo `backend-atlas-web`)
- Vite + React + TS. Một trang đọc `scenario.json` (copy từ repo public hoặc fetch raw), vẽ sơ đồ (SVG tự vẽ, không thư viện nặng), nút Back / Next / Replay, phím ← →, hiện narration + state + metrics, nhãn "Mô phỏng" luôn hiển thị. Hỏi dự đoán trước bước 1, chỉ hiện đáp án sau khi chọn.
- **Acceptance:** `npm run build` ra bundle tĩnh; điều khiển bằng bàn phím được; không gọi backend.

---

## Phase 4 — hoàn thiện lab 1

Mỗi phiếu phải có **integration test assert trạng thái DB cuối** (không chỉ đếm event) + mục tương ứng trong `docs/failure-scenarios.md`.

### P4-1 Lỗi tạm → retry
- `failMode=transient:2` → 2 lần lỗi, lần 3 thành công; event `retry_scheduled` có `attempt` và delay.
- **Acceptance:** test: 1 effect, `orders.attempts=3`, `status='done'`.

### P4-2 Lỗi liên tục → DLQ → redrive
- Khi hết attempts: add job sang `orders-dlq` (giữ data gốc + lỗi cuối), `orders.status='dead'`, event `dead_lettered`.
- `GET /runs/:runId/dlq`, `POST /runs/:runId/dlq/redrive` (body `{ orderId }` hoặc tất cả; cho phép đổi `failMode` khi redrive để mô phỏng "đã sửa bug"). Redrive tạo job mới, event `redriven`.
- **Acceptance:** test: permanent → dead + 1 job trong DLQ + 0 effect; redrive với `failMode=none` → done + đúng 1 effect; redrive lần 2 không tạo effect thứ hai.

### P4-3 Job trùng
- Gửi cùng `orderId` 2 lần (2 job khác nhau) — kể cả đồng thời (worker `concurrency: 4`).
- **Acceptance:** test chạy song song 20 lần gửi cùng order → đúng 1 effect, các lần sau có `effect_duplicate_skipped`.

### P4-4 Worker dừng / chết giữa chừng
- (a) Dừng worker, tạo 5 order, bật lại → xử lý hết (backlog đo được qua `GET /runs/:runId` hoặc `/metrics`).
- (b) `crash-after-write`: worker thoát sau khi ghi effect → lock hết hạn → BullMQ đánh dấu stalled → worker (restart) chạy lại → nhờ idempotency vẫn 1 effect. Cấu hình `lockDuration` ngắn cho lab (vd 5 s) và ghi rõ trade-off.
- Test (b) chạy worker trong **child process** để `process.exit` không giết Jest.
- **Acceptance:** test (a)(b) pass; docs giải thích lock/stalled bằng thuật ngữ BullMQ, có sơ đồ trạng thái Mermaid riêng cho BullMQ.

### P4-5 Bảo vệ demo public (ROADMAP 5d)
- Rate limit theo IP (`@nestjs/throttler`): vd 30 req/phút; tối đa 20 order mỗi run; tối đa 10 run đang hoạt động toàn hệ thống (trả 429 kèm message rõ).
- TTL: job `cleanup` lặp mỗi 10 phút xoá run hết hạn (mặc định 1 giờ) cùng orders/effects/DLQ jobs.
- SSE: tối đa 50 kết nối tổng, 3 / IP; đóng kết nối rảnh sau 10 phút.
- "Kill worker" chỉ qua `failMode=crash-after-write`; **không** có endpoint nào gọi Docker.
- Kill switch: env `LIVE_LAB_ENABLED=false` → các endpoint ghi trả 503.
- **Acceptance:** test cho 429 (vượt order/run) và 503 (kill switch); cleanup test xoá run quá hạn.

### P4-6 Docs, ADR, đo đạc
- `labs/queue-retry/docs/`: `concepts.md`, `architecture.md` (sơ đồ Mermaid luồng + trạng thái job BullMQ), `patterns.md`, `failure-scenarios.md` (6 kịch bản, mỗi cái: cách gây, điều quan sát, invariant, test nào chứng minh), `interview.md` (≥10 Q&A theo format: trả lời ngắn → "bấm kịch bản X sẽ thấy…" → trade-off).
- `docs/adr/0001-bullmq-first.md`: chọn BullMQ trước ElasticMQ, phương án bỏ qua, giới hạn.
- `loadtest/` script k6 hoặc autocannon: tạo N order, đo latency API (p50/p95), thời gian drain backlog, số lỗi. `docs/benchmark.md` ghi cấu hình máy + kết quả **do người chạy điền**, ghi rõ "máy cá nhân, không phải benchmark production". Agent không được tự bịa số.
- README lab: invariant ghi ở đầu, cách chạy từng kịch bản bằng curl.
- **Acceptance:** mọi link trong docs trỏ đúng file/test tồn tại; không có thuật ngữ SQS dùng sai cho BullMQ.

---

## Phase 5 — chuẩn bị public

### P5-1 README + kiểm tra trước khi public
- README gốc: 1 đoạn giới thiệu, sơ đồ tổng (Mermaid), bảng lab (lab 1 = done, còn lại = planned), link demo `https://api.tuanbe27.cv` (chỉ ghi những gì đã chạy thật), cách chạy lab 1, chỗ để GIF (`docs/media/lab1.gif` — chủ repo tự quay).
- Chạy `gitleaks detect` (hoặc `trufflehog`) trên toàn lịch sử, ghi kết quả vào PR. Rà tên công ty/khách hàng cũ: không được có.
- **Không** tự chuyển repo sang public — chủ repo làm.
- **Acceptance:** gitleaks sạch; README không hứa tính năng chưa có.

---

## 9. Thang chấm khi review (mỗi phiếu /10)

| Tiêu chí | Điểm |
|---|---|
| Đạt hết Acceptance, chạy lại được từ máy sạch | 3 |
| Test thật (Testcontainers), assert trạng thái DB cuối, fail khi bỏ cơ chế bảo vệ | 2 |
| Đúng ngữ nghĩa BullMQ / invariant / không side effect lặp | 2 |
| An toàn: limits, validate input, không secret, không endpoint nguy hiểm | 1 |
| Phạm vi đúng phiếu, code gọn, không thêm dependency thừa | 1 |
| Commit sạch, message có mã phiếu, docs khớp code | 1 |

Dưới 7/10 → làm lại trước khi sang phiếu sau.
