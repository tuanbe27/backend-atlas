# ADR 0003 — Rollback là dừng, không đảo migration

Sửa lỗi app rồi xác minh lại cặp đã lưu, hoặc replay trong cửa sổ phục hồi của fake; không dùng ciphertext legacy như access token sau exchange. Giữ legacy để replay, chỉ hẹn purge khi đã xác minh thành công. Ghi percent=0 và audit trong một transaction rồi dừng job. Điều kiện số lỗi tối thiểu và tỷ lệ tránh tắt toàn bộ vì một lỗi lẻ. Mô hình dựa trên [nguồn Shopify đối chiếu ngày 14/12/2026](../architecture.md#hành-vi-mô-phỏng-theo-shopify), không phải quy trình production.
