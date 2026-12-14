# Lab 5 · Kafka + transactional outbox

Lab chạy cục bộ với một broker Kafka. Luồng mô phỏng ghi đơn hàng giả định vào PostgreSQL, phát event sang Kafka và dựng báo cáo doanh số. **Invariant:** mỗi thay đổi được chấp nhận có một dòng outbox trong cùng giao dịch; mỗi eventId đóng góp tối đa một lần vào projection của run. Có thể nhận lại event sau crash. Đây không phải cam kết exactly-once giữa Kafka và PostgreSQL.

## Chạy thử

Node 24 và Docker Compose. Từ thư mục này:

```bash
docker compose --profile kafka up -d --build
bash scripts/compose-smoke.sh
BASE=http://127.0.0.1:3005
RUN=$(curl -fsS -X POST "$BASE/runs" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).runId")
curl -fsS -X POST "$BASE/runs/$RUN/orders" -H 'Content-Type: application/json' \
  -d '{"shop":"demo.myshopify.com","totalCents":3200}'
curl -fsS "$BASE/runs/$RUN/state"
curl -fsS "$BASE/metrics"
curl -N "$BASE/runs/$RUN/trace"   # SSE live, mở terminal khác để gửi thêm đơn
```

PATCH /runs/:runId/orders/:orderId nhận status và/hoặc totalCents. DELETE cùng URL huỷ đơn. Xem [hợp đồng topic, payload, key, group và snapshot](docs/architecture.md). API chỉ bind loopback :3005, Postgres :5435, Kafka không mở cổng host. Run hết hạn sau 30 phút; mặc định tối đa 5 run và 1.000 đơn/run. Projector ngắt consumer hết hạn trước khi API dọn group, topic và dữ liệu. Nếu group còn bận, API thử lại.

```bash
docker compose --profile kafka stop       # dừng, giữ dữ liệu
docker compose --profile kafka down -v    # xoá cả hai volume của lab
```

## Lỗi và kiểm thử

[Ma trận T1–T10 và giới hạn](docs/failure-scenarios.md) · [Đo minh hoạ](docs/benchmark.md) · [ADR](docs/adr).

```bash
npm ci
npm run build
npm test
npm run trace:export
```

Jest chạy nối tiếp. Mỗi suite tạo PostgreSQL 16 và Apache Kafka 4.2.0 bằng Testcontainers. Mỗi kịch bản khởi động API, relay và projector bằng tiến trình Node thật; test đọc các topic bằng consumer riêng. Khi export, sáu JSON nằm tại trace-fixtures/ hoặc TRACE_EXPORT_DIR, không commit ở bước này. CI kiểm đủ bước, nguồn và dữ liệu nhạy cảm rồi upload artifact `trace-fixtures-kafka-outbox`. Xem [chi tiết thời điểm chụp](docs/architecture.md#quan-sát).

Mặc định không nhận hook. Để thử lỗi cục bộ, chạy lại Compose với `LAB_MODE=true docker compose --profile kafka up -d`. Tạo run mới rồi gọi:

```bash
curl -fsS -X POST "$BASE/__lab/runs/$RUN/faults" -H 'Content-Type: application/json' \
  -d '{"fault":"kafka-fail-send:5"}'
```

Có thể thay bằng relay-crash-after-send, projector-crash-after-db, projector-crash-before-db, poison:<orderId>. Hook dùng một lần cho từng run (với lỗi gửi: đúng N lần; poison: mọi lần retry của bản tin đó). Tắt lab mode trả 404. Không dùng dữ liệu thật.
