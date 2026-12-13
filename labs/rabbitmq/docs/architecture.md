# Lab 3: hành trình một thông báo

```mermaid
flowchart TD
  A[API] -->|order.event.channel| T[notify: topic]
  A --> F[audit: fanout]
  A --> D[ops: direct]
  F --> C[audit: classic]
  D -->|ops.inspect| C
  T --> Q[email, sms, webhook-out: quorum]
  C --> W[Consumer]
  Q --> W
  W -->|inbox và hiệu ứng cùng transaction| P[(PostgreSQL)]
  P -->|commit xong| K[Manual ack]
  W -->|lỗi tạm: publish có confirm rồi ack bản cũ| R[retry qua TTL]
  R -->|hết TTL, giữ routing key| T
  W -->|nack không requeue| L[dlx: topic]
  Q -->|vượt delivery-limit| L
  L --> B[parking]
  B --> V[Quan sát x-death và ack]
```

## Khởi tạo và dọn theo run

[API](../src/api/main.ts) tạo UUID, giữ chỗ dưới khóa giao dịch, kiểm tra số run và khai báo topology trước khi đặt `ready=true`. Tối đa 20 run mặc định. Tiền tố 8 ký tự được ràng buộc duy nhất trong [schema](../migrations/001_init.sql). Khi hết hạn (mặc định 30 phút), API xóa queue và exchange rồi xóa run; các dòng liên quan đi theo khóa ngoại. Consumer ngừng nhận run hết hạn. Đây là dọn dữ liệu lab, không phải cam kết xử lý nốt backlog trước khi xóa.

## Routing và hợp đồng HTTP

`POST /runs/:id/notify` lấy `routingKey`, `payload` là object JSON tối đa 4.096 byte, tùy chọn `messageId` là UUID và `exchange`. UUID nên giữ nguyên khi thử lại. [Khai báo AMQP](../src/shared/rabbit.ts) thêm hậu tố `.<run8>` để cô lập từng run.

| Exchange | Kiểu | Đích |
|---|---|---|
| notify (mặc định) | topic | `order.*.email`, `order.*.sms`, `order.*.webhook-out`; T1 thêm queue thăm dò tạm khớp `order.#` |
| audit | fanout | Mọi publish **vào exchange này** tới queue audit, không tự sao chép từ notify |
| ops | direct | Chỉ `ops.inspect` tới queue audit |
| retry-x | fanout theo từng nấc | Queue chờ cùng nấc; hết TTL quay về notify |
| dlx | topic | `#` vào parking |

`201` nghĩa là API đã nhận confirm mà không có mandatory return. Broker có thể xác nhận cả message không route được: `basic.return` đến trước confirm, API ghép theo `correlationId` riêng cho từng lần publish rồi trả `422`. Vì thế counter `confirmed` chỉ tính publish route thành công theo API. `503` khi mất confirm không chứng minh broker chưa nhận. Consumer ack là chuyện khác.

## Worker, retry và quan sát

[Consumer](../src/consumer/main.ts) chạy process riêng. Ba queue công việc là quorum, audit là classic. Prefetch giới hạn số delivery chưa ack trên mỗi consumer, không phải số bản ghi gom thành một batch. Trong T3, `0` bỏ giới hạn phía client, không có nghĩa broker phải cho giữ vô hạn. Trình giám sát tạo lại channel bị đóng; process đã chết cần một process khác.

Lỗi tạm dùng hai queue chờ 250 và 750 ms. Đến lần 3 vẫn lỗi thì nack không requeue. Ca poison dùng đường khác: nack requeue ngay cho tới giới hạn quorum đã đặt là 4. Đọc `x-delivery-count` để theo dõi requeue và `x-death` để xem lý do broker dead-letter. Khi ứng dụng publish lại, nó chuyển số lần thử trong header riêng chứ không tự viết lịch sử broker. Hãy kiểm tra `x-death` ở từng lần giao, không cộng dồn bằng cách giả định bản cuối mang đủ lịch sử.

[Trace](../src/shared/trace-protocol.ts) qua PostgreSQL LISTEN/NOTIFY và SSE chỉ dành cho listener trực tuyến. Recorder đọc DB, chỉ số, sau đó đọc HTTP API nội bộ của RabbitMQ. Số liệu broker được lấy mẫu bất đồng bộ; thứ tự snapshot không chứng minh quan hệ nhân quả.

Tài liệu chính thức đã đọc 14/12/2026: [exchange](https://www.rabbitmq.com/docs/4.2/exchanges), [queues](https://www.rabbitmq.com/docs/4.2/queues), [prefetch](https://www.rabbitmq.com/docs/4.2/consumer-prefetch), [ack và confirm](https://www.rabbitmq.com/docs/4.2/confirms), [quorum](https://www.rabbitmq.com/docs/4.2/quorum-queues), [TTL](https://www.rabbitmq.com/docs/4.2/ttl), [DLX](https://www.rabbitmq.com/docs/4.2/dlx), [HTTP API](https://www.rabbitmq.com/docs/4.2/http-api-reference).
