# ADR 0001: Pin RabbitMQ 4.2 and use AMQP 0-9-1 publisher confirms

## Bối cảnh

Lab 3 mô phỏng email, SMS và webhook gửi ra ngoài; lab không giao thông báo thật. Cần chạy cùng một broker thật trong Compose và Testcontainers; các ca học dựa vào ack, prefetch, dead lettering và sự khác nhau giữa publisher confirm và routing.

## Quyết định

- Dùng `amqplib@2.4.4` (MIT). Đã kiểm `npm view amqplib@2.4.4 engines license dependencies types`: Node ≥18, có sẵn khai báo TypeScript, không có dependency; package là JavaScript AMQP 0-9-1, không cần addon native/prebuilt binary trên Node 24. Bản stable này được đăng lên npm 11/12/2026. [Npm version](https://www.npmjs.com/package/amqplib/v/2.4.4), [mã nguồn và release](https://github.com/amqp-node/amqplib/releases/tag/v2.4.4), [API client](https://amqp-node.github.io/amqplib/channel_api.html#confirmchannel).
- Dùng Docker Official Image `rabbitmq:4.2.9-management`, tag đa kiến trúc đã kiểm qua Docker Hub: `sha256:576aeaa75079aaa056cbec02de01327105d9c4dac6ab5281fc837993d0dacc20` (manifest amd64 `sha256:80b734eee447186a8cf25213ab1991fbea90771b6facfacf8af3bf1e68a0c796`). Pin tag cụ thể; management API chỉ ở mạng Compose nội bộ để đọc ready/unacked/consumers, không publish port broker/management ra host trong Compose. Broker và core plugins theo MPL-2.0; image gồm các thành phần có giấy phép riêng. [Docker Official Image](https://hub.docker.com/_/rabbitmq), [manifest tag](https://hub.docker.com/v2/repositories/library/rabbitmq/tags/4.2.9-management), [giấy phép upstream](https://github.com/rabbitmq/rabbitmq-server/blob/v4.2.9/LICENSE).
- Dùng confirm channel và `mandatory: true`; theo dõi `correlationId` riêng của từng lượt publish đang chờ để xử lý `return` trước confirm. Confirm chỉ xác nhận phần broker, không xác nhận consumer đã xử lý và không đảm bảo đã route tới queue: broker có thể gửi `basic.return` trước confirm cho message không route được. Lỗi hoặc đóng kết nối/channel phải báo lỗi cho các lượt đang chờ, không coi publish trả `true` là đã gửi; nếu xác nhận thất lạc thì trạng thái chưa biết, phát lại có thể trùng. [RabbitMQ confirms 4.2](https://www.rabbitmq.com/docs/4.2/confirms), [reliability 4.2](https://www.rabbitmq.com/docs/4.2/reliability), [client close/change log](https://github.com/amqp-node/amqplib/blob/v2.4.4/CHANGELOG.md).
- RabbitMQ 4.2 mặc định giới hạn redelivery của quorum queue là 20 khi không bị policy ghi đè. Ca test có thể dùng ngưỡng nhỏ hơn được cấu hình tường minh. Chọn default dead-letter **at-most-once** cho bài lab một node; **at-least-once** yêu cầu đặt chiến lược phù hợp, overflow `reject-publish` và cấu hình DLX đúng. Test đọc `x-delivery-count` cho lần giao lại và `x-death` khi broker dead-letter, không dùng lẫn hai trường. Một node không chứng minh được nhân bản hay chịu mất node. [Quorum queues 4.2](https://www.rabbitmq.com/docs/4.2/quorum-queues#poison-message-handling), [DLX 4.2](https://www.rabbitmq.com/docs/4.2/dlx).

## Phương án đã cân nhắc

- RabbitMQ 4.3: không chọn cho bài này vì `basic.nack` requeue không còn tăng failed delivery count dùng cho delivery limit; như vậy không còn minh hoạ đúng T5 theo phiếu. [Quorum queues 4.3](https://www.rabbitmq.com/docs/4.3/quorum-queues#poison-message-handling).
- Plugin delayed message không thuộc lõi broker. Theo tài liệu plugin, mỗi tin chờ chỉ có một bản trên đĩa tại node lưu trữ; mất node đó có thể mất lịch gửi. Chọn các queue chờ theo nấc TTL + DLX của lõi broker; thời hạn là ngưỡng để được quay lại, không phải lịch chính xác (xử lý quá hạn còn phụ thuộc queue/broker). [TTL 4.2](https://www.rabbitmq.com/docs/4.2/ttl), [giới hạn plugin](https://github.com/rabbitmq/rabbitmq-delayed-message-exchange#limitations).
- Đọc chỉ số bằng `basic.get` thay vì management: bỏ vì đây là thao tác nhận message thật, không phải quan sát read-only; `basic.qos` không kiểm soát prefetch của `basic.get`. [RabbitMQ confirms 4.2](https://www.rabbitmq.com/docs/4.2/confirms#prefetch).

## Hệ quả

Giữ được kiểm thử failover cấp **process** và routing thực mà không thêm addon native hoặc dịch vụ broker production. Cần chấp nhận duplicate khi mất xác nhận và timeout, cùng chi phí vận hành các queue chờ, DLX và management. Xem [publisher và topology](../../src/shared/rabbit.ts), [supervisor](../../src/consumer/main.ts) và [harness](../../src/test-support/harness.ts) để đối chiếu pin image, đường lỗi channel và giới hạn của lab.

Tất cả nguồn trên được đối chiếu **14/12/2026 (giờ Việt Nam)**.
