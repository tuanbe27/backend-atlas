# ADR 0002: RabbitMQ cho thông báo theo routing key

## Bối cảnh

Lab cần gửi tác vụ độc lập tới email/SMS/webhook-out giả lập, và có đường audit riêng. Không cần lưu log để người tiêu thụ tuỳ ý đọc lại theo offset.

## Quyết định

Dùng topic exchange cho `order.<event>.<channel>`, fanout cho audit, direct cho thao tác vận hành. Quorum cho kênh tác vụ và classic cho audit; Docker đơn node để học routing và ack, không dùng kết quả làm bằng chứng HA. [RabbitMQ Exchanges 4.2](https://www.rabbitmq.com/docs/4.2/exchanges), [Quorum Queues 4.2](https://www.rabbitmq.com/docs/4.2/quorum-queues), đọc 14/12/2026.

## Phương án đã cân nhắc

- [Lab 1 BullMQ](../../../queue-retry/README.md) giữ các job gắn với Redis và worker; không minh hoạ trực tiếp AMQP routing, mandatory return và DLX.
- [Lab 5 Kafka](https://kafka.apache.org/documentation/#intro_concepts_and_terms) có log, offset, retention và nhiều nhóm đọc độc lập; không cần các đặc tính đó để xử lý một tác vụ thông báo. Xem [hợp đồng topic Lab 5](../../../kafka-outbox/docs/architecture.md).
- Queue tự trì hoãn qua plugin: thêm yêu cầu vận hành ngoài broker lõi. TTL + DLX bộc lộ các nấc chờ và overhead một queue mỗi nấc. [TTL](https://www.rabbitmq.com/docs/4.2/ttl), [so sánh plugin](https://github.com/rabbitmq/rabbitmq-delayed-message-exchange#limitations), đọc 14/12/2026.

## Hệ quả

[Bindings và queue](../../src/shared/rabbit.ts) cho phép xử lý linh hoạt theo pattern, nhưng phải quản lý bindings, queue sống theo run và parking. Đã ack không đồng nghĩa có thể tìm lại theo offset; nếu cần replay phải giữ nguồn riêng.
