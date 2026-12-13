# Lab 4: Redis concurrency

Ba đường chạy trong một lab cục bộ: tóm tắt đơn theo shop, đồng bộ tồn kho, và bộ giới hạn lệnh Admin API **giả lập**. Không gọi Shopify hay dùng dữ liệu thật.

## Invariant

- Với cấu hình lease đủ cho thời gian rebuild, một đợt miss key nóng ở chế độ `lock` chỉ có một truy vấn tổng hợp. Sau crash phải chờ lease cũ hết hạn trước khi một waiter rebuild.
- Postgres không áp dụng ghi từ fencing token cũ hơn hoặc bằng token đã lưu.
- Bucket cho qua tối đa `capacity + refill × thời gian`; tất cả API process dùng cùng đồng hồ Redis.
- Mọi key Redis của lab thuộc `rc:{runId}:` và có TTL. Run hết hạn sau `RUN_TTL_MINUTES`; Postgres dọn các run hết hạn theo chu kỳ.

## Chạy

```bash
docker compose -f labs/redis-concurrency/compose.yaml --profile redis up -d --build
bash labs/redis-concurrency/scripts/compose-smoke.sh
curl -fsS http://127.0.0.1:3003/health
```

API `3003`, Postgres `5434`, Redis `6381` chỉ bind loopback. Truyền `LAB_MODE=true` cho Compose để bật các header giả lập lỗi và `pg_sleep`. Không expose lab ra Internet; cài đặt trong `.env.example` chỉ dành cho lab.

```bash
cd labs/redis-concurrency
npm ci
npm run build
npm test             # yêu cầu Docker (Postgres 16 và Redis 7 thật)
npm run trace:export # mặc định ghi vào trace-fixtures/
```

Test chạy hai tiến trình Nest độc lập, dùng chung Postgres và Redis. Export không thay assert; snapshot đọc **sau khi nhận** event, nên có thể phản ánh một bước đã tiến xa hơn dưới tải đồng thời.

Dừng: `docker compose -f labs/redis-concurrency/compose.yaml --profile redis down`. Xoá luôn dữ liệu của lab: thêm `-v`.

- [Kiến trúc](docs/architecture.md), [kịch bản và giới hạn đã biết](docs/failure-scenarios.md#giới-hạn-đã-biết)
- [Benchmark minh hoạ](docs/benchmark.md)
- ADR [Cache-aside](docs/adr/0001-cache-aside-delete-on-write-and-rebuild-lock.md) · [Fencing token](docs/adr/0002-redis-lock-needs-fencing-token.md)
