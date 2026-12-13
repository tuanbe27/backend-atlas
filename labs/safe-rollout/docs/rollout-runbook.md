# Runbook mô phỏng: chuyển expiring offline token

Tạo run mới và đặt `RUN` theo response. Các ngưỡng và thời lượng trong lab là minh hoạ.

```bash
API=http://127.0.0.1:3008
curl -fsS -H 'Content-Type: application/json' -d '{"shopCount":1000}' "$API/runs"
ROOT="$API/runs/$RUN"
flag() { curl -fsS -X PUT -H 'Content-Type: application/json' -d "$1" "$ROOT/flags/expiring_tokens"; }
migrate() { curl -fsS -H 'Content-Type: application/json' -d '{"batchSize":100}' "$ROOT/migrations/expiring-tokens/run"; }
flag '{"percent":1,"reason":"start canary"}'
migrate
curl -fsS "$ROOT/metrics"
```

1. **1%:** xem `migrated`, `verify_failed`, `migration_failed`, `auto_rollbacks` và HTTP provider. Nếu có lỗi, điều tra rồi chạy lại, không tăng %.
2. **10%:** đổi percent bằng `flag`, chạy từng batch; xác minh tập 1% vẫn thuộc cohort, không có lỗi mới. Theo dõi thêm `refresh_waited`, `refresh_failed_retryable`, `reauth_required`.
3. **50%:** kiểm không có backlog migration lỗi, tăng dần từng batch. Theo dõi pool DB và tỉ lệ provider 503.
4. **100%:** chỉ tiếp tục nếu toàn bộ canary xác minh được, không tăng 401/503 hoặc lỗi refresh. Kiểm audit và đối chiếu số shop `active` trước purge.

## Dừng / cứu shop

```bash
flag '{"percent":0,"killed":true,"reason":"rollback: stop new shops"}'
curl -fsS "$ROOT/metrics"
# Sau khi sửa lỗi app, giữ fake Shopify đang chạy và giữ nguyên TOKEN_ENC_KEY:
curl -fsS -H 'Content-Type: application/json' -d '{}' "$ROOT/migrations/expiring-tokens/retry-failed"
```

Migration đọc flag lại trước từng shop. Evaluator cache cũ tối đa `FLAG_CACHE_MS` (mặc định 2 giây). Giữ kill switch trong lúc sửa; đánh giá lại metric và xác minh shop lỗi đã active rồi mới mở lại theo từng cohort. Không dùng lại token legacy đã bị vô hiệu. Purge chỉ gọi khi đã xác minh và qua `LEGACY_RETAIN_MS`:
```bash
curl -fsS -X POST "$ROOT/maintenance/purge-legacy"
```
