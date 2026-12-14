# ADR 0003: Ghi side effect trước ack, chống trùng theo đích

## Bối cảnh

Consumer có thể chết sau khi Postgres commit nhưng trước RabbitMQ ack. Broker có thể giao lại cùng message. Lỗi tạm thời cần retry có giới hạn, không giữ một slot consumer vô hạn.

## Quyết định

Inbox có khoá `run_id, queue_name, message_id` và cùng transaction với side effect. Khi gửi lại có trì hoãn, publish bản bền vào retry exchange của nấc chờ, đợi confirm rồi ack bản nhận. Hết hạn TTL, broker dead-letter quay lại topic giữ routing key. Lỗi cuối dùng nack không requeue tới parking, không giả định DLX mặc định có đảm bảo at-least-once. [Confirm](https://www.rabbitmq.com/docs/4.2/confirms), [DLX](https://www.rabbitmq.com/docs/4.2/dlx), đọc 14/12/2026.

## Phương án đã cân nhắc

- Auto-ack hoặc ack sớm: message có thể mất nếu tiến trình chết trước ghi DB.
- Chỉ lưu message ID không kèm đích: sai nếu hai queue thuộc hai đích hợp lệ cho cùng một sự kiện.
- Nack requeue ngay: dễ tạo vòng lặp nóng. Chỉ dùng riêng ca poison để quan sát giới hạn broker.
- Exactly-once từ publisher confirm: confirm không bao trùm transaction Postgres và chỉ thuộc phía publisher.

## Hệ quả

Có thể xuất hiện hai lần phát do crash giữa confirm retry và ack message cũ. Inbox bảo vệ bản ghi side effect trong Postgres của lab, không tự làm email/SMS bên ngoài idempotent. Khi đích thật có side effect riêng cần khóa idempotency hoặc thỏa thuận xử lý trùng với đích. Xem [schema](../../migrations/001_init.sql) và [consumer](../../src/consumer/main.ts).
