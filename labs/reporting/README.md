# Lab 6 — Reporting pipeline

Báo cáo theo shop và giờ UTC. Đầu vào là snapshot đơn hàng qua Kafka; đầu ra là số đơn còn hiệu lực, doanh thu theo cent và lịch sử phiên bản đã xuất. BigQuery **mô phỏng** bằng schema riêng trong TimescaleDB/PostgreSQL. Không gọi dịch vụ cloud.

## Chạy cục bộ

```sh
cd labs/reporting
docker compose up -d --build
bash scripts/compose-smoke.sh
docker compose down -v

# Tuỳ chọn: đọc một bản tin thật do outbox Lab 5 gửi rồi chuyển tiếp sang topic Lab 6.
docker compose --profile with-lab5 up -d --build
WITH_LAB5=true bash scripts/compose-smoke.sh
docker compose --profile with-lab5 down -v
```

Chỉ API lắng nghe 127.0.0.1:3006. Không publish cổng Kafka hoặc PostgreSQL. Trong profile bổ sung, Lab 5 dùng DB riêng, chung broker, không expose API nguồn. Script chuyển payload nguyên dạng, thay header run-id khi phát sang topic mới; không phải connector duy trì liên tục.

## Thử bằng HTTP

```sh
base=http://127.0.0.1:3006
id=$(curl -fsS -X POST -H 'Content-Type: application/json' -d '{}' "$base/runs" | node -pe 'JSON.parse(require("fs").readFileSync(0)).runId')
# Mở cửa sổ khác để xem SSE trước khi POST: curl -N "$base/runs/$id/trace"
curl -fsS "$base/runs/$id/events" -H 'Content-Type: application/json' -d '{"events":[
  {"orderId":"03000000-0000-4000-8100-000000000001","eventId":"02000000-0000-4000-8100-000000000001","shop":"sample.example.test","type":"order.created","version":1,"occurredAt":"2026-01-02T08:02:00Z","data":{"totalCents":3500,"status":"open"}},
  {"orderId":"03000000-0000-4000-8100-000000000001","eventId":"02000000-0000-4000-8100-000000000002","shop":"sample.example.test","type":"order.updated","version":2,"occurredAt":"2026-01-02T08:35:00Z","data":{"totalCents":3800,"status":"open"}}
]}'
curl -fsS "$base/runs/$id/report?shop=sample.example.test&from=2026-01-02T08:00:00Z&to=2026-01-02T09:00:00Z"
curl -fsS "$base/runs/$id/state"
curl -fsS "$base/metrics"
curl -fsS "$base/health"
```

POST xác nhận Kafka đã nhận, không chờ projection. Report lọc theo giờ bắt đầu, khoảng [from, to); số cent bigint trả dạng chuỗi, finalized là đã chốt, complete là không có gap đã biết. State có raw_count, các bảng, metrics và offset từng partition; SSE chỉ giao tin trực tiếp. TTL mặc định 30 phút; tối đa 5 run và 1000 sự kiện HTTP mỗi run, tối đa 100 mỗi lần gửi. Không đưa dữ liệu thật vào lab.

## Kiểm thử

Node 24, Docker: `npm ci && npm run build && npm test`. Jest tự khởi động hai container dùng cổng ngẫu nhiên và chạy các tiến trình riêng. `TRACE_EXPORT_DIR=/tmp/rp-traces npm run trace:export` để ghi lại năm kịch bản (thư mục riêng, không ghi đè bằng chứng trong Git). Không có biến này trong npm test thì không ghi fixture.

Để kiểm độ nhạy của test, chạy `npm run build && node scripts/check-mutations.cjs` trên Linux. Mỗi lần chỉ đổi một cơ chế trong bản build tạm, chạy ca liên quan rồi hoàn nguyên. Lỗi hạ tầng không tính là bằng chứng cơ chế bị tắt.

- [Kiến trúc và hợp đồng](docs/architecture.md)
- [Lựa chọn, nguồn tài liệu và license](docs/adr/0001-reporting.md)
- [Lỗi có thể thử và giới hạn](docs/failure-scenarios.md)
- [Cách đo](docs/benchmark.md)
