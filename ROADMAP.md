# Backend Atlas — Roadmap

Mục tiêu: một project vừa **khoe kỹ năng backend** (đúng với CV: Node.js/TypeScript, Shopify SaaS, async, data platform), vừa là **sổ tay học lại + lưu kinh nghiệm thực tế** (các lỗi đã gặp khi chạy production).

**Một site duy nhất, đơn vị là *chủ đề*.** Gộp cả: bài học có sơ đồ chạy + bài đọc sâu kiểu refactoring.guru + câu hỏi phỏng vấn (từ `basic-known-ledge`) + sự cố thật. Ưu tiên **đầy đủ cho phỏng vấn**.

**designedtoscale.app = tài liệu học, không phải đối thủ.** Học kiến thức chung ở đó (có thể mua khoá ~US$8 nếu cần). Atlas không làm lại 40 bài của họ: chủ đề chung chỉ có Q&A + ghi chú + link; sơ đồ chạy/bài sâu dành cho ~10–12 chủ đề có kinh nghiệm thật. Chỉ học cách trình bày từng bước, không chép nội dung/giao diện.

---

## 0. Quyết định đã chốt / cần chốt

| Mục | Đề xuất | Lý do |
|---|---|---|
| Ngôn ngữ chính | **Node.js + TypeScript (NestJS)** | Khớp CV 7 năm. Nhà tuyển dụng đọc CV Node mà repo là Java thì lệch. (Mock trước ghi Java — đổi lại.) |
| Ngôn ngữ học thêm | Go (gateway / rate limiter), Python (data pipeline) — **tuỳ chọn, làm sau** | Học thêm, không bắt buộc cho CV |
| Đề tài nghiệp vụ | **Mini Shopify app backend**: OAuth/install → webhook → queue → worker → report | CV mới nhấn mạnh "5+ năm Shopify apps, end-to-end trên App Store" — demo đúng mảng đó là mạnh nhất |
| Repo | `tuanbe27/backend-atlas`, public, monorepo `/backend /web /content /infra` | |
| Domain | `atlas.tuanbe27.cv` (web), `api.tuanbe27.cv` (backend) | |
| Hosting backend | VPS riêng `my-vps` (8 core, 15 GB RAM) + Docker Compose; domain qua nginx-proxy-manager sẵn có. Lab chạy trong network `atlas` riêng, có `mem_limit` | Kafka/Elastic không chạy được trên Workers; giới hạn RAM để lab lỗi không kéo sập các app cá nhân khác chạy chung máy |
| Chi phí | Chỉ dùng dịch vụ **hết free thì dừng**, không bật gì tự tính tiền | Theo quyết định không bật R2 |
| Public và phần khoá | Phần **khớp CV** public đầy đủ (code, replay, ADR, bài thiết kế mẫu); phần **luyện phỏng vấn** khoá trên web. Xem mục 5e | Nhà tuyển dụng chỉ lướt README; luyện phỏng vấn để dành cho khu riêng, sau này có thể thành khoá học (chốt 14/12/2026) |

---

## 1. Cấu trúc mỗi trang chủ đề

**Điểm riêng của Atlas: xem để hiểu → chạy để kiểm chứng → tự giải thích để ôn phỏng vấn.** Không làm khoá system design 40 bài; vài chủ đề sát kinh nghiệm thật, đi sâu tới lỗi và bằng chứng sửa lỗi.

### 1a. Ba chế độ trên cùng một chủ đề

| Chế độ | Người dùng làm gì | Nguồn dữ liệu | Cần backend? |
|---|---|---|---|
| **Học từng bước** | Next / Back / Replay, xem diễn giải + trạng thái thay đổi | Kịch bản mô phỏng viết sẵn (`scenario.json`) | Không |
| **Chạy lab thật** | Gửi request, gây lỗi, xem worker / retry / DLQ | Backend thật, cập nhật qua SSE | Có |
| **Ôn phỏng vấn** | Đọc câu hỏi, tự trả lời, mở gợi ý rồi câu trả lời mẫu | Nội dung biên soạn | Không |

- Dùng chung **một sơ đồ và một bộ thuật ngữ**, nhưng luôn gắn nhãn **"Mô phỏng"** hoặc **"Lab thật"**. Timing trong mô phỏng là số minh hoạ, không phải benchmark.
- Bài học không được phụ thuộc vào backend đang chạy → web vẫn dùng được khi VPS tắt lab.
- Không xây 3 hệ thống: bản đầu chỉ cần **sơ đồ + bộ điều khiển bước + phần giải thích**; chế độ live thêm sau, tái dùng cùng sơ đồ (event SSE map vào cùng node/trạng thái).

### 1b. Đơn vị bài học = một câu hỏi nhỏ, không phải cả công nghệ

"Queue & Retry" là tên lab/chủ đề; bên trong tách thành bài ngắn, ví dụ:
- Vì sao đưa công việc ra khỏi request?
- Retry có thể làm side effect chạy hai lần như thế nào?
- Worker chết sau khi ghi DB nhưng trước khi ack/hoàn tất thì sao?
- Lock / visibility timeout quá ngắn gây chuyện gì?
- Khi nào chuyển sang DLQ, và redrive thế nào cho an toàn?

Mỗi bài theo khung cố định:

**Vấn đề → Dự đoán kết quả → Chạy từng bước → Gây lỗi → Cách sửa → Trade-off → Câu hỏi phỏng vấn → Code/test liên quan.**

Bước **"Dự đoán trước khi xem"** là bắt buộc (vd: "DB đã ghi, worker chết trước khi hoàn tất job. Job quay lại thì điều gì xảy ra?") — luyện suy luận và diễn đạt, không chỉ đọc cho quen.

File: `content/<topic>/lessons/<slug>.md` (lời giảng, frontmatter có `question`, `prediction`, `relatedTests`) + `<slug>.scenario.json` (các bước: node nào sáng, trạng thái, số liệu minh hoạ).

### 1c. Các tab đọc thêm

Ngoài 3 chế độ, chủ đề vẫn có các tab tài liệu (tab nào chưa có thì ẩn):

| Tab | Nội dung | Chủ đề nào có |
|---|---|---|
| **Tổng quan** | Bối cảnh thật, lý thuyết cốt lõi, trade-off, nguyên tắc rút ra | Tất cả |
| **Phỏng vấn** | Câu hỏi + đáp án gợi ý, lọc theo mức (cơ bản / senior), đánh dấu "đã thuộc" | **Tất cả** — nguồn `basic-known-ledge` |
| **Sơ đồ chạy** | = chế độ "Học từng bước" / "Lab thật" ở 1a | ~10–12 chủ đề ⭐ (mục 2) |
| **Đọc sâu** | Kiểu refactoring.guru: vấn đề → giải pháp → cấu trúc → code TS chạy được (mục 5) | Pattern + chủ đề ⭐ |
| **Config** | File chạy được thật (Dockerfile, compose, mapping Elastic, Redis, SQL…) | Chủ đề hạ tầng (nhóm E) |
| **Sự cố** | Incident note thật (mục 4) | Khi có |

Chủ đề chung không có kinh nghiệm riêng (DNS, CDN, CAP, consensus, sharding…) chỉ cần tab Tổng quan + Phỏng vấn + link học (designedtoscale, system-design-primer…).

---

## 2. Danh sách bài (bám CV + designedtoscale)

⭐ = làm trước, đủ để đưa vào CV.

### A. System Scaling
| # | Bài | Gắn với kinh nghiệm CV |
|---|---|---|
| ⭐A1 | Request lifecycle & latency (đo thời gian từng tầng) | Health check, CloudWatch |
| A2 | Scale up vs scale out, stateless service | Gộp background job vào app chính |
| ⭐A3 | Cache-aside với Redis, TTL, invalidation, stampede | Redis trong hầu hết project |
| A4 | CDN & object storage (S3/CloudFront, signed URL) | Digital Downloads app |
| A5 | Load balancing & health check | Deployment workflows |

### B. Data Systems
| # | Bài | Gắn với kinh nghiệm CV |
|---|---|---|
| ⭐B1 | Chọn SQL vs NoSQL (Mongo vs Postgres) | Dùng cả hai |
| ⭐B2 | Index: compound, ESR rule (Mongo), EXPLAIN (Postgres) | Tối ưu index |
| ⭐B3 | Transaction, isolation level, race condition, lock | Fix race condition dashboard |
| B4 | Time-series: TimescaleDB hypertable, compression, retention | Reporting platform |
| B5 | Change streams & gap recovery (resume token) | Change-stream gap recovery |
| B6 | Connection pool: kích thước, cạn pool, tuning | Tune pool cho concurrent workload |
| B7 | Replication & failover, read replica | |
| B8 | Sharding, hotspot, consistent hashing | |
| B9 | Unique ID trong hệ phân tán (UUIDv7, Snowflake) | |
| ⭐B10 | Data warehouse: batch load BigQuery, partition/cluster, chi phí query | Batched BigQuery delivery |
| B11 | Search với Elasticsearch: mapping, analyzer, sync từ DB | Học thêm |

### C. Async & Service Communication
| # | Bài | Gắn với kinh nghiệm CV |
|---|---|---|
| ⭐C1 | Queue & worker: SQS vs BullMQ, visibility timeout | SQS + BullMQ workers |
| ⭐C2 | Retry, backoff, DLQ, poison message | Retry/DLQ paths |
| ⭐C3 | Idempotency (webhook gửi trùng, xử lý 2 lần) | Shopify webhooks |
| ⭐C4 | Distributed lock với Redis (và khi nào lock sai) | Redis locks |
| C5 | Webhook: verify HMAC, trả 200 nhanh, xử lý sau | HMAC/JWT controls |
| C6 | Pub/Sub, event schema, validation & fallback | Event pipeline schema validation |
| C7 | Realtime: polling vs SSE vs WebSocket | Dùng cho chính UI Atlas |
| C8 | REST vs GraphQL, rate limit của API bên thứ 3 | Shopify GraphQL cost limit |

### S. Shopify app backend (điểm mạnh riêng theo CV)
| # | Bài | Gắn với kinh nghiệm CV |
|---|---|---|
| ⭐S1 | OAuth & cài app, session/offline token, **expiring offline token** | Token provider + feature-flag migration |
| ⭐S2 | Webhook Shopify: verify HMAC, mandatory GDPR webhooks, xử lý trùng | Webhooks |
| S3 | Billing API: subscription, usage charge | Add-charge revenue logic |
| S4 | GraphQL Admin API: cost-based rate limit (leaky bucket), bulk operations | Hardened Shopify retries |
| S5 | Metafields & storefront public API (app proxy, HMAC-signed token) | Metafields swatches/bundles |

### D. Reliability & Delivery
| # | Bài | Gắn với kinh nghiệm CV |
|---|---|---|
| ⭐D1 | **Rollout an toàn: feature flag, canary, rollback** | Feature-flagged token migration |
| ⭐D2 | Migration dữ liệu không downtime (expand → migrate → contract) | Offline → expiring token |
| D3 | Timeout, retry, circuit breaker | Shopify connection retries |
| D4 | Rate limiting & bảo vệ quá tải | |
| D5 | Observability: log có cấu trúc, metric, trace, alert | CloudWatch alerting |
| D6 | Testing: unit, integration (Testcontainers), contract | |
| D7 | CI/CD: GitHub Actions, deploy, secrets | Pipeline vừa dựng |

### E. Ops toolbox (học cách viết config)
| # | Bài | Nội dung |
|---|---|---|
| ⭐E1 | Docker & Dockerfile (multi-stage, image nhỏ, non-root) | |
| ⭐E2 | Docker Compose cho cả hệ thống, healthcheck, depends_on | |
| E3 | Postgres config cơ bản (pool, `work_mem`, autovacuum) | |
| E4 | Redis config (maxmemory, eviction policy, persistence) | |
| E5 | Elasticsearch: index template, mapping, ILM, snapshot | |
| E6 | Nginx / reverse proxy, TLS | |
| E7 | Kafka & RabbitMQ config (topic/partition, retention; exchange, queue policy) | xem lab 3, 5 |

### F. Applied design (luyện phỏng vấn)
- F1 Thiết kế hệ thống xử lý đơn hàng Shopify (webhook → queue → report)
- F2 URL shortener / notification service / report pipeline

---

## 3. Nguyên tắc vận hành (khẩu ngữ) — tiếng Việt + thuật ngữ

Dùng làm "câu chốt" cuối mỗi bài và để nói khi phỏng vấn.

| Nguyên tắc | Thuật ngữ | Câu nói khi phỏng vấn (EN) |
|---|---|---|
| Backup trước, thay đổi sau | backup before change | "Before any risky change, I take a backup and verify I can actually restore it." |
| Backup chưa thử restore = chưa có backup | restore drill | "A backup you haven't restored is just a hope." |
| Thử phạm vi nhỏ trước, ổn mới mở toàn bộ | canary release, phased rollout | "Roll out to a small slice first, watch the metrics, then expand." |
| Bật/tắt bằng cờ, không bằng deploy | feature flag, kill switch | "Ship dark behind a flag so rollback is a toggle, not a redeploy." |
| Luôn có đường lui trước khi tiến | rollback plan | "No rollout without a written rollback step." |
| Giới hạn vùng ảnh hưởng | blast radius | "Keep the blast radius small: one store, one region, one percent." |
| Chạy thử không ghi trước | dry run | "Run it in dry-run mode first and diff the result." |
| Đổi schema theo 3 bước | expand → migrate → contract | "Add the new field, backfill, switch reads, then remove the old one." |
| Làm lại nhiều lần vẫn cùng kết quả | idempotent | "Every job must be safe to run twice." |
| Đo trước khi tối ưu | measure first | "Profile before optimizing; don't guess." |
| Lỗi phải lộ ra, không nuốt | fail loudly, alerting | "If it fails silently, it will fail for weeks." |
| Có giới hạn thời gian cho mọi lời gọi ngoài | timeout everything | "Every external call gets a timeout and a retry budget." |
| Viết lại sự cố, không đổ lỗi | blameless postmortem | "We fix the system, not blame the person." |
| Có hướng dẫn xử lý sẵn | runbook | "Write the runbook before you need it at 2 a.m." |
| Tránh deploy lúc không ai trực | change freeze | "No risky deploys before a weekend or holiday." |

> Có thể bổ sung dần — mỗi lần gặp sự cố mới, rút thêm 1 dòng.

---

## 4. Sổ sự cố (Incident log) — phần "lưu kinh nghiệm"

Mỗi sự cố = 1 file `content/incidents/<yyyy-mm>-<slug>.md`, mẫu:

```
# <Tên ngắn>
- Thời gian / hệ thống:
- Hiện tượng (người dùng thấy gì):
- Ảnh hưởng (bao nhiêu store/đơn/người, bao lâu):
- Nguyên nhân gốc (root cause):
- Cách xử lý tạm (mitigation):
- Cách sửa dứt điểm (fix):
- Lẽ ra phát hiện sớm hơn bằng gì (detection):
- Nguyên tắc rút ra: (link mục 3)
- Bài học liên quan: (link mục 2)
```

Chủ đề gợi ý để bạn nhớ lại và điền **chi tiết thật** (mình không bịa nội dung):
- Change stream bị đứt, mất sự kiện → gap recovery (B5)
- Message xử lý lỗi lặp vô hạn / dồn DLQ (C2)
- Webhook xử lý 2 lần → dữ liệu trùng (C3)
- Race condition khi dashboard load (B3)
- Cạn connection pool khi tải đồng thời (B6)
- Migration token offline → expiring (D1, D2)
- Lỗi khi gọi Shopify API bị rate limit / timeout (C8, D3)

Bài mở đầu nên là sự cố **cá nhân** (không vướng bảo mật): bot Telegram trên VPS — bước "báo đã nhận nút" gọi Telegram bị timeout làm chặn lệnh chính (bật điều hoà). Câu chuyện thật, failure mode rõ, dựng lại được bằng dữ liệu giả.

### Ẩn danh sự cố từ công ty cũ (bắt buộc trước khi đăng)
Không chỉ đổi tên. Phải bỏ: tên công ty/khách hàng/store, dữ liệu khách hàng, payload & log thật, domain/host nội bộ, credential, số liệu kinh doanh thật (đổi thành bậc độ lớn: "hàng nghìn store"), chi tiết kiến trúc nhạy cảm. Kiểm tra nghĩa vụ bảo mật (hợp đồng/NDA) trước khi public. Tái hiện bằng dữ liệu giả trong lab.

---

## 5. Trang "Patterns" kiểu refactoring.guru (blog chia sẻ)

Song song với "bài học có sơ đồ chạy" (mục 2), có thêm một khu **đọc như blog**: mỗi pattern một trang dài, nhiều hình + code. Đây là nơi chuyển kho ghi chú dạng chữ sẵn có thành bài có **code chạy được và hình minh hoạ**.

### Nguồn nội dung có sẵn
`D:\projects\personal\basic-known-ledge\content` — 16 chủ đề, ~4.600 dòng (JS/TS, Node, NestJS, Express, Shopify, AWS, Database, System design, API, Git/CI, Behavioral, Design patterns, Docker, Redis, Microservices patterns, Security). Hiện chủ yếu là chữ + sơ đồ ASCII.
> Lưu ý: repo đó đang **private** (`tuan995/basic-known-ledge`). Đưa sang repo public nghĩa là công khai nội dung — rà lại trước (tên công ty/khách hàng, thông tin nội bộ).

### Khung mỗi bài (theo cấu trúc refactoring.guru, nội dung backend)
1. **Ý đồ** (Intent) — 1–2 câu + 1 hình tổng quan
2. **Vấn đề** — tình huống thật, có hình "trước khi áp dụng"
3. **Giải pháp** — hình "sau khi áp dụng"
4. **Ví dụ đời thường** (analogy)
5. **Cấu trúc** — sơ đồ (class / sequence / luồng dữ liệu), vẽ bằng SVG hoặc Mermaid
6. **Code TypeScript chạy được** — nằm trong repo, có test, bài viết nhúng code từ file thật (không chép tay)
7. **Khi nào dùng / không dùng**
8. **Các bước triển khai**
9. **Ưu / nhược** (trade-off)
10. **Liên quan pattern khác** + link sang bài học có sơ đồ chạy (mục 2) và sự cố (mục 4)
11. **Câu hỏi phỏng vấn**

### Danh sách bài
| Nhóm | Pattern | Nguồn có sẵn |
|---|---|---|
| ⭐ Reliability | Retry + exponential backoff + jitter, Dead-letter queue, Idempotency key, Circuit breaker, Timeout budget, Bulkhead | 15-microservices-patterns |
| ⭐ Data | Cache-aside / write-through, Distributed lock (Redis), Outbox, CDC, CQRS, Batching / bulk write | 14-redis, 07-database |
| Workflow | Saga (orchestration vs choreography), Strangler fig (migrate dần), Expand–contract, Feature flag | 15-microservices-patterns |
| Integration | Webhook receiver, Adapter cho API bên thứ 3 (Shopify), Anti-corruption layer, Rate limiter (token bucket) | 05-shopify, 09-api-design |
| ⭐ GoF trong NestJS | Strategy, Factory, Adapter, Decorator, Observer, Chain of responsibility (middleware/guard/interceptor) | 12-design-patterns, 03-nestjs |

### Hình minh hoạ — làm sao cho không "toàn chữ"
- Sơ đồ cấu trúc / sequence: **Mermaid** (viết bằng chữ, tự render → dễ sửa, không cần công cụ vẽ).
- Hình "trước / sau" và analogy: SVG đơn giản, cùng bộ icon với sơ đồ bài học.
- Ví dụ chạy được: mỗi pattern 1 thư mục `examples/<pattern>/` + test; khi rảnh có thể gắn nút "Run" gọi backend như bài học.
- Chạy `npx impeccable detect` trước khi đăng để tránh kiểu giao diện "AI làm".

---

## 5b. Labs — hệ thống chạy thật cho các chủ đề ⭐ (gộp từ plan GPT)

Mỗi chủ đề ⭐ có một **lab**: code chạy thật + kịch bản lỗi bấm thử được. Tab "Sơ đồ chạy" trên web lấy trạng thái từ lab; phần nào là mô phỏng thì ghi rõ "mô phỏng".

### Danh sách lab
| # | Lab | Loại | Nội dung chính |
|---|---|---|---|
| 1 | **Queue & Retry** — BullMQ trước, SQS (ElasticMQ) sau | Khớp CV | retry/backoff, DLQ + redrive, idempotent consumer; BullMQ: lock/stalled job; SQS: visibility timeout |
| 2 | **Webhook** | Khớp CV | verify HMAC, xử lý trùng, trả 200 nhanh rồi đẩy vào queue |
| 3 | **RabbitMQ** | Học thêm (hay bị hỏi) | exchange direct/topic/fanout, routing key, ack/nack, prefetch, DLX, quorum queue |
| 4 | **Redis concurrency** | Khớp CV | cache-aside, stampede, distributed lock, token bucket |
| 5 | **Kafka + Outbox** | Học thêm (hay bị hỏi) | topic/partition, consumer group, offset & rebalance, thứ tự theo key, at-least-once vs exactly-once, compaction; outbox → Kafka giải dual-write |
| 6 | **Reporting pipeline** | Khớp CV | đọc event từ Kafka, chống đếm trùng, event đến muộn, TimescaleDB, batch BigQuery, gap recovery |
| 7 | **Elasticsearch** | Học thêm (hay bị hỏi) | mapping, analyzer (có tiếng Việt), inverted index, scoring, đồng bộ từ Kafka/CDC, reindex không downtime bằng alias, ILM |
| 8 | **Safe rollout** | Khớp CV | feature flag, canary, rollback (mô phỏng token migration) |
| 9 | **Docker deployment** | Nền tảng | multi-stage, network, volume, healthcheck vs readiness |

Các lab nối thành một chuỗi, nên mỗi lab sau dùng lại lab trước:
`Webhook → Queue → (Outbox) → Kafka → Reporting / Elasticsearch`

So sánh các loại queue (và nhiều lựa chọn công nghệ khác) nằm ở lab riêng **Tech Decisions** — mục 5c.

**Tài nguyên máy:** Kafka (chế độ KRaft, 1 node) ~1 GB RAM, Elasticsearch ~1–2 GB, RabbitMQ ~200 MB. Dùng Compose profiles để chỉ bật lab đang học. VPS `my-vps` còn ~12 GB RAM trống, đủ chạy demo public (bật lab theo profile).

### Khung thư mục mỗi lab
```text
labs/queue-retry/
├── api/                  # API tạo & theo dõi job
├── worker/               # consumer
├── compose.yaml          # chạy độc lập: docker compose --profile queue up
├── docs/
│   ├── concepts.md          # định nghĩa, nguyên lý
│   ├── architecture.md      # luồng dữ liệu, quyết định thiết kế
│   ├── patterns.md          # pattern, khi nào dùng, trade-off
│   ├── failure-scenarios.md # các kịch bản lỗi & cách hệ thống phục hồi
│   └── interview.md         # Q&A
├── .env.example
└── README.md             # chạy độc lập, chạy chung, test, giới hạn, cách xoá dữ liệu
```
`docs/` chính là nội dung các tab trên web (web đọc lại markdown, người xem không phải sang GitHub).

### Format trả lời câu hỏi phỏng vấn
**Trả lời ngắn (2–3 câu) → ví dụ trong lab ("bấm kịch bản X sẽ thấy…") → trade-off / câu hỏi đào sâu.**

### Lab 1 — BullMQ và SQS là hai mô hình khác nhau, không gộp

Chung: câu hỏi học, yêu cầu idempotency, invariant. Riêng: **mỗi adapter có sơ đồ trạng thái và failure scenario riêng**.

| | BullMQ (làm trước) | SQS qua ElasticMQ (làm sau) |
|---|---|---|
| Nhận việc | worker lấy job, giữ **lock** (tự gia hạn) | `ReceiveMessage` → message ẩn trong **visibility timeout** |
| Xong việc | job chuyển `completed` | phải **`DeleteMessage`**; không delete → message xuất hiện lại |
| Worker chết giữa chừng | lock hết hạn → job **stalled** → quay lại `wait` (giới hạn `maxStalledCount`) | hết visibility timeout → message hiện lại, `ApproximateReceiveCount` tăng |
| Retry | `attempts` + `backoff` trong job options | nhận lại sau timeout; backoff tự làm (`ChangeMessageVisibility`) |
| DLQ | **không có sẵn** — tự chuyển sang queue `*-dlq` khi hết attempts (hoặc dùng `failed` set) | redrive policy `maxReceiveCount` → DLQ; redrive về queue gốc |

Không gọi cơ chế lock/stalled của BullMQ là "visibility timeout". ElasticMQ ghi rõ là **môi trường tương thích cho lab, không chứng minh toàn bộ hành vi AWS SQS**.

### Lab 1 — kịch bản (bản BullMQ)
1. Luồng bình thường: tạo đơn → enqueue → worker xử lý → ghi DB → completed.
2. Lỗi tạm thời: worker lỗi → retry (backoff) → thành công.
3. Lỗi liên tục: hết attempts → chuyển DLQ → xem & redrive an toàn.
4. Job trùng: gửi cùng event 2 lần → side effect chỉ ghi 1 lần (idempotency key + unique constraint).
5. Worker dừng: tắt worker, tạo job, bật lại → backlog được xử lý tiếp.
6. Worker chết **sau khi ghi DB, trước khi job hoàn tất** → lock hết hạn → stalled → chạy lại → nhờ idempotency, DB vẫn đúng.

Bản SQS lặp lại 1–5, thay 6 bằng: không `DeleteMessage` → hết visibility timeout → nhận lại; quá `maxReceiveCount` → DLQ.

### Observability ngay từ lab 1 (nhẹ, chưa cần stack giám sát)
Structured log (JSON), `runId` + `correlationId` xuyên API → queue → worker → DB, số lần retry, thời gian xử lý, độ dài backlog. Cùng event này đẩy ra SSE cho chế độ "Lab thật".

### Lộ trình lab 1 (~24–32 giờ, 6–8 giờ/tuần)
- **T1:** API + BullMQ + worker + Postgres, luồng thành công, structured log + `correlationId`, trace qua SSE.
- **T1b:** một lát cắt web: 1 bài "Học từng bước" rất nhỏ (mô phỏng) cho luồng này — kiểm chứng format bài học sớm.
- **T2:** retry, DLQ + redrive, idempotency, worker chết giữa chừng + test có assertion trạng thái DB.
- **T3:** chế độ "Lab thật" (bấm kịch bản, SSE) + bảo vệ demo public (5d).
- **T4:** docs, ADR, load test nhỏ, Q&A, README, GIF → **public repo**.
- **Sau public:** adapter ElasticMQ (SQS) với sơ đồ trạng thái riêng.

### Checklist hoàn thành mỗi lab
- [ ] Chạy độc lập theo README và truy cập được từ web chung
- [ ] ≥1 luồng thành công + ≥2 kịch bản lỗi bấm thử được
- [ ] UI hiển thị trạng thái thật, phần mô phỏng ghi rõ
- [ ] Đủ 5 file `docs/` + liên kết sự cố & nguyên tắc liên quan
- [ ] Test luồng chính; không commit secret hay dữ liệu công ty
- [ ] GIF/video demo ngắn + hướng dẫn dừng/xoá dữ liệu local

**Bằng chứng hiểu đúng:**
- [ ] **Invariant** ghi rõ trong README/docs — vd "job có thể giao nhiều lần, nhưng side effect trong phạm vi lab chỉ ghi một lần".
- [ ] **Assertion sau lỗi**: test kiểm tra trạng thái cuối trong DB sau mỗi kịch bản lỗi, không chỉ "thấy retry trên UI".
- [ ] **ADR** ngắn (`docs/adr/NNNN-*.md`): lựa chọn chính, phương án bỏ qua, giới hạn.
- [ ] **Đo đạc**: một load test nhỏ (k6/autocannon) ghi cấu hình máy, tải, latency, backlog, lỗi — không suy ra năng lực production từ VPS dùng chung.
- [ ] Observability tối thiểu: structured log + `correlationId` + số retry + thời gian xử lý + backlog.
- [ ] Ít nhất 1 bài "Học từng bước" (có bước dự đoán) trỏ tới test tương ứng.

> Đã chốt: 2 repo — `backend-atlas` public (code + nội dung học/phỏng vấn trong `content/`) + web private. README chỉ đưa phần nổi bật, ghi chú dài để trong `content/`.

---

## 5d. Bảo vệ demo public (bắt buộc trước khi mở nút gây lỗi cho người ngoài)

- Rate limit theo IP cho API lab; giới hạn số job mỗi lượt và **số lượt chạy đồng thời** toàn hệ thống.
- Dữ liệu tách theo lượt chạy (`runId`), TTL tự dọn (job, row DB, key Redis).
- Giới hạn số kết nối SSE (tổng + theo IP), timeout kết nối rảnh.
- "Kill worker" **không** được điều khiển Docker trên VPS: worker nhận lệnh giả lập crash qua cơ chế giới hạn sẵn (vd flag trong job/Redis → `process.exit` hoặc bỏ dở job), chỉ tác động worker của lab.
- `mem_limit` chưa đủ: thêm `cpus`, `pids_limit`, giới hạn log (`logging.options.max-size`), Redis `maxmemory`, giới hạn dung lượng/retention Postgres để không ăn đĩa của app khác trên VPS.
- Có kill switch tắt chế độ "Lab thật" (web tự rơi về "Học từng bước").

---

## 5c. Lab "Tech Decisions" — chọn công nghệ nào, khi nào

Câu hỏi "vì sao chọn X mà không chọn Y" xuất hiện ở hầu hết buổi phỏng vấn senior. Lab này gom tất cả vào một chỗ; mỗi so sánh là một trang `labs/tech-decisions/docs/<chủ-đề>.md`.

### Khung mỗi trang so sánh
1. **Câu hỏi phỏng vấn** đúng như người ta hay hỏi.
2. **Bảng so sánh** theo tiêu chí cố định (xem dưới).
3. **Cây quyết định** "nếu… thì…" — 4–6 nhánh.
4. **Chi phí** — mô hình tính tiền, free tier, chi phí ẩn (công vận hành, egress).
5. **Tôi đã chọn gì ở công việc và vì sao** — lấy từ kinh nghiệm thật (vd dùng cả SQS lẫn BullMQ: khi nào cái nào).
6. **Câu trả lời mẫu**: ngắn → ví dụ trong lab → trade-off.
7. **Đo thật khi làm được** — chạy cùng một tải trên các lựa chọn (throughput, latency, RAM, cold start) bằng script trong lab, kèm bảng kết quả + cấu hình máy. Số đo trên máy cá nhân, ghi rõ không phải benchmark chuẩn.

Tiêu chí chung: mô hình hoạt động · đảm bảo (thứ tự, delivery, consistency) · hiệu năng · khả năng scale · công vận hành · chi phí · hệ sinh thái/tuyển người · rủi ro khoá nhà cung cấp (lock-in).

### Danh sách so sánh
| Nhóm | So sánh | Liên kết lab |
|---|---|---|
| ⭐ Messaging | SQS vs BullMQ vs RabbitMQ vs Kafka (+ Google Pub/Sub, EventBridge) — queue vs log, thứ tự, replay, throughput | lab 1, 3, 5 |
| ⭐ Hạ tầng chạy code | Tự host (VPS / Docker Compose / Kubernetes) vs container managed (ECS, Cloud Run) vs serverless (Lambda, Cloudflare Workers) — cold start, giới hạn thời gian chạy, chi phí theo tải, vendor lock-in | lab 9 + `cf-deploy-demo` |
| ⭐ Database | PostgreSQL vs MongoDB vs DynamoDB; khi nào cần time-series (TimescaleDB) | B1, B4 |
| ⭐ Analytics | Query thẳng DB chính vs read replica vs TimescaleDB vs BigQuery vs ClickHouse | lab 6 |
| Cache | Redis vs Memcached vs cache trong process (LRU) vs CDN | lab 4 |
| Search | Elasticsearch vs OpenSearch vs Postgres full-text vs Meilisearch/Typesense | lab 7 |
| API | REST vs GraphQL vs gRPC; polling vs SSE vs WebSocket | C7, C8 |
| Auth | Session vs JWT; tự làm vs Auth0/Cognito/Clerk; API key vs HMAC vs OAuth | S1, C5 |
| Kiến trúc | Monolith vs modular monolith vs microservices | |
| Framework / ORM (Node) | Express vs NestJS vs Fastify; Prisma vs TypeORM vs query builder (Kysely/Knex) vs SQL thuần | |
| Job hẹn giờ | cron vs delayed job trong queue vs EventBridge Scheduler / Cloud Scheduler | lab 1 |
| File | S3/R2 vs lưu trong DB; upload trực tiếp qua presigned URL vs qua server | A4 |
| Deploy | rolling vs blue-green vs canary; feature flag tự làm vs LaunchDarkly/Unleash | lab 8 |
| Observability | CloudWatch vs Prometheus + Grafana vs Datadog / Sentry | D5 |
| Chung | Build vs buy (tự làm hay dùng dịch vụ) | |

⭐ = làm trước (hay bị hỏi nhất và khớp CV).

---

## 5e. Phần public và phần luyện phỏng vấn (khoá)

Chốt ngày 14/12/2026. Bản chi tiết (nguồn đã kiểm, checklist trước beta và trước khi thu tiền) nằm trong repo web.

**Nguyên tắc:** thiết kế và bằng chứng của chính mình thì **public**, đó là lời giải mẫu. **Bài luyện** dựa trên lời giải đó thì **khoá**: đề bài, gợi ý từng bước, câu hỏi đào sâu, câu trả lời mẫu, tiêu chí chấm. Mỗi chủ đề có một ví dụ public. Link trong CV và README không bao giờ dẫn vào chỗ khoá.

| Loại lab | Lab | Public | Khoá |
|---|---|---|---|
| Khớp CV | 1, 2, 4, 6, 8 | Code, test, ADR, replay đầy đủ, bài thiết kế mẫu (`docs/designs/`). Lên README mục "What this proves" | Bài tập biến thể, câu hỏi đào sâu, câu trả lời mẫu |
| Học thêm | 3, 5, 7 | Code (gắn nhãn "Học thêm"), một trang "cách hoạt động", có thể kèm 1 scenario replay mẫu | Các scenario còn lại, bài thiết kế, bài luyện |
| Nền tảng | 9 | Code. Chỉ lên "Khớp CV" khi có việc làm thật kèm bằng chứng | – |

- **Bộ luyện mẫu miễn phí:** Lab 1 (dự đoán → replay → trả lời → tự chấm).
- **Bài khoá phải khác bài public ở ít nhất một ràng buộc làm đổi quyết định thiết kế**, không chỉ đổi con số. Quy mô trong bài thiết kế ghi là giả định, không phải kết quả đo.
- **Nội dung khoá không bao giờ commit vào repo public này.** Nó nằm ở repo web private và chỉ được Worker trả về sau khi xác thực. Thứ gì đã public coi như không thu hồi được (fork, cache).

**Thứ tự:** bộ kiểm giao diện của web → ngừng phát đáp án ra trang tĩnh (trừ Lab 1) → README sắp lại theo hướng nhà tuyển dụng (song song) → bài thiết kế mẫu webhook pipeline cho 10k shop → khu khoá và beta theo lời mời.

---

## 6. Thứ tự làm

Đi theo lát cắt dọc (vertical slice): sớm có một luồng chạy thật + một bài học trên web để kiểm chứng format, rồi mới đào sâu.

1. ✅ Tạo repo + khung monorepo + Docker Compose.
2. ⭐ CI/CD tối thiểu cho API (push `main` → build image → deploy VPS).
3. ⭐ Một luồng BullMQ chạy thật (lab 1 T1): Postgres, Redis, worker, structured log, trace SSE.
4. ⭐ Một bài "Học từng bước" rất nhỏ trên web (mô phỏng, có bước dự đoán) cho luồng đó.
5. ⭐ Hoàn thiện lab 1: kịch bản lỗi, test có assertion DB, ADR, load test, bảo vệ demo (5d), docs.
6. ⭐ README (sơ đồ, GIF, link demo) → **public repo** → đưa vào CV.
7. ⭐ Chuyển Q&A của `basic-known-ledge` sang chế độ **Ôn phỏng vấn** (rà thông tin nội bộ trước) + sự cố bot Telegram + bảng nguyên tắc. Q&A dạng luyện tập thuộc phần khoá (mục 5e), không đưa vào repo public.
8. Adapter ElasticMQ cho lab 1; pattern ⭐ sang trang Patterns.
9. Lab 2 → 4 → 8 (khớp CV) rồi 5 → 6 → 7 → 3, song song Tech Decisions.
10. Dashboard theo dõi deploy + tiến độ (đọc từ GitHub Issues).

---

## Ghi chú CV (bản 11/12/2026)
- Tiêu đề: *Senior Backend Developer | Shopify Apps · Node.js*; 7+ năm Node/TS, **5+ năm Shopify apps end-to-end** (OAuth, install, Billing, webhooks, metafields, storefront API).
- Công ty cũ 04/2020 – **08/2026** (đã nghỉ) → project này là thứ thể hiện mình vẫn đang làm.
- Có dòng "dùng Claude Code/Codex/Gemini, review & verify trước khi merge" → repo nên có lịch sử commit sạch, test, PR review rõ ràng để khớp câu này.
