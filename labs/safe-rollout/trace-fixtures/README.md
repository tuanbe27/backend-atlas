# Trace fixtures Safe Rollout

Sáu JSON được chép nguyên byte từ [artifact `trace-fixtures-safe-rollout`](https://github.com/tuanbe27/backend-atlas/actions/runs/49153365942/artifacts/16692633017) của [CI run 49153365942](https://github.com/tuanbe27/backend-atlas/actions/runs/49153365942), chạy trên `main` tại `699cb038909fa4731fee1b7da7cab9673ded0247`. **Không sửa tay** các JSON. Mỗi file ghi `test.file`, `test.name`, `gitSha` và `ciRunUrl`. Nếu cần tự thu trace để kiểm thử, đặt `TRACE_EXPORT_DIR` sang thư mục tạm để không ghi đè các fixture này.

| Fixture | Scenario |
|---|---|
| `sr-flag-rollout.json` | Cohort nhỏ 10% → 25% → 100% rồi kill switch |
| `sr-provider-hmac.json` | HMAC hợp lệ, các trường hợp bị từ chối |
| `sr-refresh-single-flight.json` | 30 request cùng cần refresh |
| `sr-refresh-errors.json` | Retry tạm thời và refresh token không dùng được |
| `sr-canary.json` | Canary 25%, giữ legacy ciphertext |
| `sr-auto-rollback.json` | Dừng sau lỗi xác minh, sửa lỗi rồi chuyển phần còn lại |

Thứ tự bước là thứ tự nhận event. Snapshot đọc sau event nên có thể thấy trạng thái của bước tiếp theo trong burst. Chỉ các cột an toàn của `shop_tokens` có trong JSON; không xuất ciphertext hay token.
