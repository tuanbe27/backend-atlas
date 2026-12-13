# Lab 8 — Safe rollout

Lab mô phỏng. Không kết nối shop, hệ thống hay dữ liệu thật. Node 24, NestJS, PostgreSQL 16, SQL thuần và Testcontainers; không có Redis.

## Bất biến

- Tăng tỷ lệ chỉ thêm shop, không loại shop thuộc tỷ lệ cũ. Kill switch lan truyền trong thời gian TTL cache.
- Luồng refresh thành công bình thường chỉ gọi upstream một lượt cho mỗi shop khi access token cần làm mới, kể cả với hai API. Lỗi tạm thời có số lần thử lại hữu hạn và dùng cùng refresh token.
- Ghi cặp token phải khớp `token_version`; kết quả đến muộn không được ghi đè cặp mới.
- Mã hoá token bằng AES-256-GCM; mỗi bản mã có IV riêng. Không có token đầy đủ trong log, trace hoặc fixture.
- Sau khi xác minh Admin API thành công mới hẹn xoá ciphertext legacy. Rollback dừng chuyển shop mới, không hoàn tác token đã đổi.

## Chạy local

```bash
cd labs/safe-rollout
export TOKEN_ENC_KEY="$(openssl rand -base64 32)"
export PROVIDER_HMAC_SECRET="$(openssl rand -base64 32)"
docker compose --profile rollout up -d --build
bash scripts/compose-smoke.sh
docker compose --profile rollout down -v
```

Lệnh cuối chỉ xoá volume Postgres của lab. API công khai của lab: `127.0.0.1:3008`; Postgres: `127.0.0.1:5438`. Provider lắng nghe cổng 3108 trong container API, không publish ra host; fake Shopify chỉ ở network Compose. HMAC không thay thế giới hạn mạng; không triển khai lab này lên Internet. Với máy có Docker, chạy `npm ci && npm run build && npm test`. Windows không có Docker: chạy trong Codespace hoặc đọc CI.

`POST /runs` nhận `{"shopCount":20}`, trả `{runId,shops}`; xem `GET /runs/:runId/events` và `GET /runs/:runId/metrics`. `npm run trace:export` ghi sáu JSON vào `trace-fixtures/` (hoặc `TRACE_EXPORT_DIR`). CI công bố artifact `trace-fixtures-safe-rollout`; snapshot đọc sau khi nhận event, không phải ảnh chụp nguyên tử với thao tác nghiệp vụ.

- [Kiến trúc và hành vi token mô phỏng](docs/architecture.md)
- [Tình huống lỗi và giới hạn](docs/failure-scenarios.md)
- [Runbook rollout và rollback](docs/rollout-runbook.md)
- [Benchmark minh hoạ](docs/benchmark.md)
