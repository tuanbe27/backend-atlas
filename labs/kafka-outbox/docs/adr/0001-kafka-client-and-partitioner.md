# 0001 — Client, partitioner và broker của lab 5

## Bối cảnh

Đối chiếu trước khi viết code, **14/12/2026 (UTC+7)**. Các liên kết dưới đây được đọc cùng ngày. Lab 6/7 phải xác định được partition từ cùng một chuỗi orderId, kể cả khi consumer dùng Java.

- `npm view` (dist-tag **latest**, không tính prerelease) và GitHub Releases: [kafkajs trên npm](https://www.npmjs.com/package/kafkajs) và [GitHub v2.2.4](https://github.com/tulios/kafkajs/releases/tag/v2.2.4) cùng chỉ tới **2.2.4, 27/02/2023**. [Client Confluent trên npm](https://www.npmjs.com/package/@confluentinc/kafka-javascript) và [GitHub v1.11.1](https://github.com/confluentinc/confluent-kafka-javascript/releases/tag/v1.11.1) cùng chỉ tới **1.11.1, 03/12/2026**. Đây là ngày phát hành bản ổn định, không suy ra dự án kia đã ngừng hoạt động.
- Trong Codespace Linux x86_64, chạy `npm i --foreground-scripts @confluentinc/kafka-javascript@1.11.1` trong `docker run --rm node:24-bookworm-slim`. Node **24.24.0**, node-pre-gyp tải [binary ABI 137, glibc x64](https://github.com/confluentinc/confluent-kafka-javascript/releases/download/v1.11.1/confluent-kafka-javascript-v1.11.1-node-v137-linux-glibc-x64.tar.gz), không compile; `require('@confluentinc/kafka-javascript').librdkafkaVersion` trả **2.16.0**.

## Quyết định

Ghim Confluent 1.11.1 và dùng Debian bookworm-slim cho cả build và runtime. Trong `src/shared/kafka.ts` đặt `partitioner: 'murmur2_random'` ở cấp librdkafka cho mọi producer. [Mã adapter](https://github.com/confluentinc/confluent-kafka-javascript/blob/v1.11.1/lib/kafkajs/_producer.js) và [hướng dẫn migration](https://github.com/confluentinc/confluent-kafka-javascript/blob/v1.11.1/MIGRATION.md): khi dùng block kafkaJS, mặc định này tương thích Java; không dùng createPartitioner. [librdkafka thuần](https://github.com/confluentinc/librdkafka/blob/master/CONFIGURATION.md) mặc định **consistent_random** (CRC32), không giống Java. Với key UTF-8 khác null dùng Murmur2, bỏ bit dấu rồi modulo số partition. Không gửi key null (sẽ chọn ngẫu nhiên). Tombstone có **value** null, không phải key null.

Chọn [apache/kafka:4.2.0](https://hub.docker.com/r/apache/kafka/tags?name=4.2.0), đã pull thành công (digest `sha256:9516fb7634bad307d17c33b589fde9023003b0cb761374f500002b980a3149b9`), [KRaft một node theo ví dụ Apache](https://github.com/apache/kafka/blob/4.2.0/docker/examples/docker-compose-files/single-node/plaintext/docker-compose.yml). Compose dùng DNS nội bộ; test dùng GenericContainer với listener riêng cho cổng host được Docker gán.

## Phương án đã cân nhắc

KafkaJS thuần không cần addon nhưng bản ổn định cũ hơn; Alpine dùng musl, không thể lấy kết quả glibc ở trên làm bằng chứng tương thích. [@testcontainers/kafka 12.2.2](https://github.com/testcontainers/testcontainers-node/blob/v12.2.2/packages/modules/kafka/src/kafka-container.ts) có withKraft nhưng kiểm version Confluent Platform từ 7.0.0 và gọi đường dẫn /etc/confluent/docker/run, không dùng trực tiếp cho image Apache đã chọn.

## Hệ quả

Phải kiểm lại binary khi đổi Node/CPU/libc. Không đổi số partition hoặc encoding key mà không lập kế hoạch di chuyển; thứ tự theo key trong lab dựa trên cả hai. Broker và controller dùng chung một tiến trình: không đo khả năng chịu lỗi của cụm nhiều node.
