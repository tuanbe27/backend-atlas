# Plan: bộ repo GitHub public cho CV — "Backend Atlas"

> Bản tóm tắt để (1) nhờ người/AI khác review, (2) dán vào session mới làm tiếp.
> Chi tiết đầy đủ: `ROADMAP.md` cùng thư mục. Ngày: 12/12/2026.

## 1. Bối cảnh

- Chủ repo: Senior Backend Developer, 7+ năm **Node.js/TypeScript** (NestJS, Express), 5+ năm **Shopify apps** end-to-end (OAuth, install, Billing, webhooks, metafields, storefront API), AWS SQS/S3, BullMQ, MongoDB, Postgres/TimescaleDB, Redis, BigQuery. Vừa nghỉ công ty cũ (08/2026), đang tìm việc.
- Mục tiêu bộ repo:
  1. **Cho nhà tuyển dụng xem**: code chạy thật, có test, có demo, khớp đúng câu chuyện trong CV.
  2. **Sổ tay học lại / ôn phỏng vấn**: lý thuyết, config, trade-off, câu hỏi phỏng vấn.
  3. **Lưu kinh nghiệm thật**: sự cố production đã gặp (chỉ ghi chi tiết thật, không bịa) + nguyên tắc vận hành ("backup trước", "canary trước khi rollout toàn bộ", "mọi lời gọi ngoài phải có timeout"…), có câu tiếng Anh để nói khi phỏng vấn.
- Ràng buộc: chỉ dùng **free tier, hết thì dừng** (không bật dịch vụ tự tính tiền khi vượt). Backend chạy trên 1 VPS riêng (8 core, 15 GB RAM, Docker Compose, nginx-proxy-manager sẵn có, có app cá nhân khác chạy chung nên mọi lab phải có `mem_limit`). Web tĩnh chạy Cloudflare Workers.

## 2. Chia repo — đề xuất: 2 repo

| Repo | Quyền | Nội dung |
|---|---|---|
| `backend-atlas` | **Public** | Monorepo backend + labs + nội dung bài học + infra. Đây là repo đưa vào CV. |
| `backend-atlas-web` | Private | Giao diện web (React/Vite) đọc nội dung từ repo public, deploy lên Cloudflare Workers. |

Lý do chọn 2 repo thay vì 7 repo (1 repo/lab, như một plan khác đề xuất):
- Nhà tuyển dụng chỉ cần mở **1 link** là thấy toàn bộ: README có sơ đồ, GIF, link demo.
- Các lab nối thành chuỗi (`Webhook → Queue → Outbox → Kafka → Reporting / Elasticsearch`), dùng chung code, chung Compose, chung CI. Tách repo thì phải đồng bộ phiên bản giữa các repo.
- Một người làm, thời gian có hạn: 1 CI, 1 chỗ issue, 1 lịch sử commit sạch.
- Mỗi lab vẫn **chạy độc lập** được (`docker compose --profile <lab> up`) và có README riêng, nên sau này muốn tách lab nào ra repo riêng vẫn dễ.

Web để private vì là phần trình bày, không phải phần chứng minh năng lực backend; tránh lộ chi tiết giao diện còn dở. **Đã chốt** (sau review): giữ 2 repo; nội dung học/phỏng vấn nằm trong repo public cạnh code để người xem truy từ lời giải thích sang test. README chỉ đưa phần nổi bật, ghi chú dài để trong `content/`.

## 3. Cấu trúc repo public `backend-atlas`

```text
backend-atlas/
├── apps/api/            # NestJS: health/info, trace events (SSE), API chung cho các lab
├── labs/
│   ├── queue-retry/     # lab 1
│   ├── webhook/         # lab 2
│   ├── ...              # các lab khác (mục 4)
│   └── tech-decisions/  # lab so sánh công nghệ (mục 5)
├── content/
│   ├── <topic>/         # bài học theo chủ đề: tổng quan, phỏng vấn, đọc sâu, config
│   ├── patterns/        # bài kiểu refactoring.guru, code TS chạy được + test
│   └── incidents/       # sự cố thật, theo mẫu postmortem
├── infra/compose.yaml   # Compose profiles: chỉ bật lab đang dùng
├── ROADMAP.md
└── README.md            # sơ đồ tổng, GIF, link demo, cách chạy
```

Mỗi lab:
```text
labs/<lab>/
├── api/ · worker/ · compose.yaml · .env.example · README.md
└── docs/ concepts.md · architecture.md · patterns.md · failure-scenarios.md · interview.md
```
`docs/` chính là nội dung các tab trên web, người xem không phải sang GitHub vẫn đọc được.

## 4. Danh sách lab

| # | Lab | Loại | Nội dung chính |
|---|---|---|---|
| 1 | Queue & Retry (BullMQ trước, SQS qua ElasticMQ sau) | Khớp CV | retry/backoff, DLQ + redrive, idempotent consumer; BullMQ lock/stalled ≠ SQS visibility timeout |
| 2 | Webhook (kiểu Shopify) | Khớp CV | verify HMAC, xử lý trùng, trả 200 nhanh rồi đẩy queue |
| 3 | RabbitMQ | Học thêm | exchange, routing key, ack/nack, prefetch, DLX, quorum queue |
| 4 | Redis concurrency | Khớp CV | cache-aside, stampede, distributed lock, token bucket |
| 5 | Kafka + Outbox | Học thêm | partition, consumer group, offset/rebalance, thứ tự theo key, outbox giải dual-write |
| 6 | Reporting pipeline | Khớp CV | chống đếm trùng, event đến muộn, TimescaleDB, batch BigQuery, gap recovery |
| 7 | Elasticsearch | Học thêm | mapping, analyzer tiếng Việt, đồng bộ từ Kafka/CDC, reindex không downtime bằng alias |
| 8 | Safe rollout | Khớp CV | feature flag, canary, rollback (mô phỏng migration token Shopify) |
| 9 | Docker deployment | Nền tảng | multi-stage, network, volume, healthcheck vs readiness |

Lab 1 (bản BullMQ) có 6 kịch bản: luồng thành công · lỗi tạm → retry · lỗi liên tục → DLQ → redrive · job trùng → side effect 1 lần · tắt worker rồi bật lại · worker chết sau khi ghi DB, trước khi hoàn tất → lock hết hạn → stalled → chạy lại, DB vẫn đúng. Bản SQS (ElasticMQ, làm sau public) có sơ đồ trạng thái riêng: không `DeleteMessage` → hết visibility timeout → nhận lại → quá `maxReceiveCount` → DLQ. ElasticMQ là môi trường tương thích, không chứng minh toàn bộ hành vi AWS SQS.

Checklist xong 1 lab: chạy độc lập theo README · ≥1 luồng thành công + ≥2 kịch bản lỗi · UI hiện trạng thái thật (phần mô phỏng ghi rõ) · đủ 5 file docs · có test · không commit secret/dữ liệu công ty · GIF demo · **invariant** ghi rõ · **test assert trạng thái DB sau lỗi** · **ADR** ngắn · **load test nhỏ** (ghi cấu hình máy) · structured log + `correlationId` · ≥1 bài "Học từng bước".

Bảo vệ demo public (trước khi mở nút gây lỗi): rate limit, giới hạn job & lượt chạy đồng thời, dữ liệu theo `runId` + TTL tự dọn, giới hạn kết nối SSE, "kill worker" không đụng Docker (chỉ là lệnh giả lập trong worker lab), ngoài `mem_limit` còn `cpus`/`pids_limit`/giới hạn log/Redis `maxmemory`, có kill switch tắt chế độ live. Chi tiết: `ROADMAP.md` mục 5d.

## 5. Lab "Tech Decisions"

Gom các câu "vì sao chọn X mà không chọn Y". Mỗi trang: câu hỏi phỏng vấn → bảng so sánh theo tiêu chí cố định → cây quyết định → chi phí → **đã chọn gì ở công việc và vì sao** → câu trả lời mẫu → số đo thật (nếu làm được, ghi rõ máy cá nhân).

Ưu tiên: SQS vs BullMQ vs RabbitMQ vs Kafka · tự host vs container managed vs serverless · Postgres vs MongoDB vs DynamoDB · analytics (DB chính / replica / TimescaleDB / BigQuery / ClickHouse). Sau đó: cache, search, REST/GraphQL/gRPC, SSE/WebSocket, auth, monolith vs microservices, framework/ORM Node, cron vs delayed job, deploy strategy, observability, build vs buy.

## 6. Nội dung học (web)

- Định vị: **xem để hiểu → chạy để kiểm chứng → tự giải thích để ôn phỏng vấn.**
- Mỗi chủ đề có **3 chế độ** dùng chung một sơ đồ: **Học từng bước** (Next/Back/Replay, kịch bản mô phỏng, không cần backend) · **Chạy lab thật** (backend thật qua SSE) · **Ôn phỏng vấn** (tự trả lời → gợi ý → đáp án mẫu). Luôn gắn nhãn "Mô phỏng"/"Lab thật". Bản đầu chỉ cần sơ đồ + bộ điều khiển bước + giải thích.
- Đơn vị bài học là **một câu hỏi nhỏ** (vd "Worker chết sau khi ghi DB nhưng trước khi hoàn tất thì sao?"), khung: Vấn đề → **Dự đoán** → Chạy từng bước → Gây lỗi → Cách sửa → Trade-off → Câu hỏi phỏng vấn → Code/test liên quan.
- Tab đọc thêm: Tổng quan · Đọc sâu · Config · Sự cố.
- ~10–12 chủ đề có kinh nghiệm thật làm đầy đủ (sơ đồ chạy nối với lab). Chủ đề chung (DNS, CAP, sharding…) chỉ có Tổng quan + Phỏng vấn + link tài liệu học.
- Nguồn câu hỏi phỏng vấn: kho ghi chú cá nhân 16 chủ đề (~4.600 dòng), hiện **private** — phải rà tên công ty/khách hàng/thông tin nội bộ trước khi đưa sang repo public.
- Khu "Patterns" kiểu refactoring.guru: Retry/backoff, DLQ, Idempotency key, Circuit breaker, Outbox, Distributed lock, Saga, Strangler fig, Expand–contract, Feature flag, các GoF pattern trong NestJS. Mỗi bài có code TS chạy được + test + sơ đồ Mermaid.

## 7. Hiện trạng (12/12/2026)

- Repo `backend-atlas` đã tạo, **đang private** (sẽ chuyển public khi có README + lab 1).
- Đã có: khung monorepo, `apps/api` NestJS 11 (`/health`, `/info` trả commit), Dockerfile multi-stage non-root có healthcheck, `infra/compose.yaml` (giới hạn 256 MB RAM, 0.5 CPU), `ROADMAP.md`.
- API chạy trên VPS, public tại `https://api.tuanbe27.cv` (proxy host trong nginx-proxy-manager, Let's Encrypt, Force SSL). CI kiểm tra `/info` trả đúng commit sau mỗi deploy.
- Đã có mẫu deploy tự động: push → GitHub Actions → Cloudflare Workers (repo `cf-deploy-demo`).
- CI/CD cho API: workflow `.github/workflows/api.yml` (build + Docker build; push `main` → deploy qua SSH). Khoá deploy bị khoá vào forced command `infra/deploy/atlas-deploy.sh` (chỉ deploy được, tự rollback nếu `/info` không lên đúng commit).
- Chưa làm: lab 1, web, nội dung.
- Sự cố thật đầu tiên có thể ghi: bot Telegram trên VPS ở VN — bước "báo đã nhận nút" gọi Telegram bị timeout làm chặn luôn lệnh chính (bật điều hoà). Bài học: bước phụ không được chặn bước chính; mọi lời gọi ngoài phải có timeout và cách xử lý khi lỗi.

## 8. Thứ tự làm tiếp

Lát cắt dọc: sớm có luồng thật + bài học trên web để kiểm chứng format, rồi mới đào sâu.

1. CI/CD tối thiểu cho API: push `main` → build image → deploy VPS qua SSH (khoá riêng chỉ dùng cho deploy).
2. Một luồng BullMQ chạy thật (API → queue → worker → Postgres), structured log + `correlationId`, trace SSE.
3. Một bài "Học từng bước" rất nhỏ trên web (mô phỏng, có bước dự đoán) cho luồng đó.
4. Hoàn thiện lab 1: kịch bản lỗi, test assert DB, ADR, load test, bảo vệ demo, docs — tổng lab 1 ~24–32 giờ.
5. README public: sơ đồ tổng, GIF lab 1, link demo → **chuyển repo sang public** (không đợi 2–3 lab) → thêm link vào CV.
6. Chuyển Q&A từ kho ghi chú (sau khi rà) sang chế độ Ôn phỏng vấn + sự cố bot Telegram (bài mở đầu) + bảng nguyên tắc.
7. Adapter ElasticMQ cho lab 1; Lab 2 → 4 → 8 (khớp CV) rồi 5 → 6 → 7 → 3 (học thêm), song song Tech Decisions.

## 9. Kết quả review (12/12/2026)

1. **2 repo** (monorepo public + web private) — giữ.
2. **Nội dung học/phỏng vấn ở repo public** cạnh code (trong `content/`), README chỉ phần nổi bật.
3. **Public sau lab 1** — một lab hoàn chỉnh, giải thích được failure mode và có test thuyết phục hơn nhiều thư mục dở; nhưng phải có bảo vệ demo trước.
4. Bổ sung vào checklist: invariant, assertion DB sau lỗi, ADR, load test nhỏ, observability nhẹ (log + `correlationId`) ngay từ lab 1.
5. **Ẩn danh sự cố công ty cũ**: bỏ tên công ty/khách hàng, dữ liệu khách, payload/log thật, domain nội bộ, credential, số liệu thật (đổi thành bậc độ lớn), chi tiết kiến trúc nhạy cảm; kiểm tra nghĩa vụ bảo mật trước khi đăng. Bắt đầu bằng sự cố bot Telegram cá nhân.
6. Sửa kỹ thuật: BullMQ (lock/stalled) và SQS (visibility timeout/delete) là hai mô hình riêng, mỗi cái một sơ đồ trạng thái.

## 10. Quy ước khi làm tiếp (cho session mới)

- Thư mục local: `D:\projects\public\backend-atlas`, GitHub user `tuanbe27`. Commit **không** thêm dòng co-author/attribution AI.
- Không tự chuyển repo sang public, không tạo repo mới, không tạo SSH/deploy key khi chưa được đồng ý.
- Chỉ free tier; hỏi trước mọi thứ có thể phát sinh phí.
- Không bịa chi tiết sự cố — hỏi chủ repo.
- VPS dùng chung với app cá nhân: không dừng/xoá service khác khi chưa hỏi; mọi container lab phải có `mem_limit`.
- Trả lời bằng tiếng Việt.
