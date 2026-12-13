# 0002 — Outbox trong cùng giao dịch

## Bối cảnh

Lưu đơn xong mới gọi Kafka có hai kết quả độc lập: tiến trình có thể chết sau COMMIT, hoặc lời gọi mạng có thể thất bại. Không có bản ghi chờ gửi để thử lại. Đảo thứ tự tạo lỗi đối xứng: phát tin xong nhưng ghi đơn thất bại.

## Quyết định

- [POST/PATCH/DELETE](../../src/api/orders.controller.ts#L37) ghi đơn và gọi [appendOrder](../../src/shared/outbox.ts#L14) qua cùng client của [tx](../../src/shared/db.ts#L4). Không có lời gọi Kafka trên đường ghi đơn. T1 kiểm cả nhánh rollback.
- [Relay](../../src/relay/main.ts#L95) giữ advisory lock cấp session trên một connection chuyên dụng. [PostgreSQL 16, advisory locks](https://www.postgresql.org/docs/16/explicit-locking.html#ADVISORY-LOCKS) (đọc 14/12/2026): khoá mất khi session đóng; không cần cờ leader với TTL đoán trước. T5 giết process bằng SIGKILL. Leader sau mới có thể xác nhận việc mất khoá và phát trace, không phải process đã chết.
- [Vòng lặp](../../src/relay/main.ts#L66) đọc tăng dần theo id, chặn phần còn lại của key đã lỗi trong batch. [Gửi tuần tự](../../src/relay/main.ts#L33) tới cả hai topic, chỉ ghi published_at sau hai ack. [Producer](../../src/shared/kafka.ts#L13): enable.idempotence, acks=-1 (all), max.in.flight.requests.per.connection=1, không tắt retry. Giới hạn một request chưa ack để tránh đảo thứ tự do retry; cùng một orderId luôn dùng cùng key. Xem [cấu hình producer](https://kafka.apache.org/42/configuration/producer-configs/) và [cấu hình librdkafka](https://github.com/confluentinc/librdkafka/blob/master/CONFIGURATION.md), đọc 14/12/2026.

## Phương án đã cân nhắc

Dual-write ít mã hơn nhưng T2 phát hiện đơn có thể mất event. CDC (ví dụ Debezium) đọc WAL thay polling, đổi lại phải vận hành connector, vị trí đọc và retention. Listen-to-yourself lấy log làm nguồn trước rồi dựng DB; thay đổi mô hình hiện tại vì request không còn thấy ngay bản ghi đã xác nhận trong Postgres.

## Hệ quả

Một relay giới hạn throughput; polling thêm độ trễ. Bảng phình nếu không dọn: chỉ xoá các dòng đã phát quá OUTBOX_RETENTION_MS. Hai lần send không nguyên tử với nhau hay với PostgreSQL; lỗi lần hai hay chết trước đánh dấu có thể phát lại event lần đầu. Producer idempotence không gộp hai lần gọi cấp ứng dụng ở hai phiên khác nhau ([Apache, delivery semantics](https://kafka.apache.org/42/design/design/), đọc 14/12/2026). Vì vậy cần [inbox](0003-at-least-once-with-idempotent-consumer.md).
