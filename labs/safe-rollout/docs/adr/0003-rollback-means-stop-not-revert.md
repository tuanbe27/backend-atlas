# ADR 0003 — Rollback là dừng, không trả về token cũ

- **Trạng thái:** Chấp nhận

## Bối cảnh

Lab mô phỏng đổi token offline legacy lấy cặp mới. Fake Shopify thôi chấp nhận token legacy cho Admin API ngay từ lần exchange đầu. Hạ flag không làm token cũ hoạt động lại. Giữ dữ liệu để phục hồi khác với dùng lại dữ liệu đó để gọi API.

## Quyết định

1. Trước exchange, đánh dấu shop `migration_pending` để provider không trả legacy. Lưu cặp mới nhưng giữ `legacy_token_enc` làm đầu vào replay nếu xác minh lỗi. Chỉ xác minh thành công mới đánh dấu `expiring/active` và đặt mốc purge; purge chỉ xoá sau mốc đó.
2. Sau mỗi shop đã thử, tính `verifyFailed / (migrated + failed)` của **đợt hiện tại**. Rollback khi đồng thời đạt `ROLLBACK_MIN_FAILURES` (mặc định 3) và `ROLLBACK_FAIL_RATIO` (mặc định 0,2). Ghi flag về 0, bật `killed`, ghi audit và tăng bộ đếm rollback trong cùng transaction. Sau đó dừng batch, không bắt đầu shop tiếp theo.
3. `retry-failed` không phụ thuộc flag. Xác minh cặp đã lưu trước; nếu chưa được, thử replay bằng legacy trong cửa sổ còn hiệu lực rồi xác minh lại. Chỉ chọn shop lỗi hoặc bị gián đoạn, không chọn shop mới.

## Phương án đã cân nhắc

- **Quay lại token legacy:** fake đã vô hiệu nó, nên đổi DB hoặc hạ flag không khôi phục quyền dùng.
- **Xoá legacy ngay sau exchange:** mất đầu vào replay nếu cặp mới chưa được xác minh hoặc chưa được lưu.
- **Dừng vì một lỗi hoặc chỉ nhìn tỷ lệ:** một mẫu nhỏ có thể làm tỷ lệ nhảy cao. Dùng cả số lỗi tối thiểu lẫn tỷ lệ để cân bằng dừng sớm và tránh báo động vì lỗi lẻ.

## Hệ quả

- Dừng cohort mới mà vẫn cứu được shop đã đổi khi kill switch còn bật. Phải giữ ciphertext thêm một thời gian; nếu hết cửa sổ và không còn cặp dùng được, cần re-auth ngoài lab.
- Chỉ tính lỗi xác minh trong đợt, không bao phủ lỗi đến sau. Xem [hành vi mô phỏng và nguồn Shopify](../architecture.md#hành-vi-mô-phỏng-theo-shopify).
