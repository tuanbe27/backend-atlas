# Trace fixtures Safe Rollout

Các JSON được tạo từ integration tests chạy với Postgres thật và hai API khi kiểm đồng thời. Không lưu JSON sinh ra vào Git trong phiếu này; tải artifact `trace-fixtures-safe-rollout` từ workflow `lab-safe-rollout`. Chạy `npm run trace:export` nếu có Docker. Provenance nằm trong từng file (`test.file`, `test.name`, `gitSha`, `ciRunUrl`).

| Fixture | Scenario |
|---|---|
| `sr-flag-rollout.json` | Cohort nhỏ 10% → 25% rồi kill switch |
| `sr-provider-hmac.json` | HMAC hợp lệ, các trường hợp bị từ chối |
| `sr-refresh-single-flight.json` | 30 request cùng cần refresh |
| `sr-refresh-errors.json` | Retry tạm thời và refresh token không dùng được |
| `sr-canary.json` | Canary 25%, giữ legacy ciphertext |
| `sr-auto-rollback.json` | Dừng sau lỗi xác minh, sửa lỗi rồi chuyển phần còn lại |

Thứ tự bước là thứ tự nhận event. Snapshot được đọc sau event, có thể thấy trạng thái của bước tiếp theo trong burst. Chỉ các cột an toàn của `shop_tokens` có trong JSON; không xuất ciphertext hay token.
