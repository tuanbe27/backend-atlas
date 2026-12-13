# Lab 5 · Từ đơn hàng đến projection

```mermaid
flowchart LR
  client -->|POST, PATCH, DELETE| API
  API -->|A: cùng transaction| PG[(Postgres orders + outbox)]
  PG -->|B: chưa gửi| R[Relay giữ advisory lock]
  R -->|C: orderId| O[orders]
  R -->|F: snapshot hoặc tombstone| S[order-state]
  R -->|sau hai ack| PG
  O --> PA[Projector A]
  O --> PB[Projector B]
  PA & PB -->|D: inbox và projection| P[(Postgres projection + totals)]
  PA & PB -->|E: hết retry| DLT[orders.dlt]
  DLT --> Rec[(dlt_records)]
  PG & P -->|NOTIFY| API
  API -->|SSE| client
```

- **A.** [API](../src/api/orders.controller.ts#L37) khoá run khi tạo đơn để chặn hai request vượt giới hạn. PATCH dùng UPDATE tăng version ngay trên dòng bị khoá. DELETE là huỷ mềm: giữ trạng thái cancelled và version, không nhận thêm thay đổi. [Outbox](../src/shared/outbox.ts#L14) chép snapshot đầy đủ từ RETURNING.
- **B.** Một [relay](../src/relay/main.ts#L66) poll các event chưa gửi theo id; chặn các version sau của đơn đang lỗi trong batch. Hai ack mới đánh dấu, nên có thể phát trùng khi chết giữa chừng. [ADR 0002](adr/0002-transactional-outbox-over-dual-write.md).
- **C.** Khoá và số partition ổn định giúp định tuyến cùng một đơn. Không suy ra thứ tự giữa các đơn trên hai partition. Idempotence của producer không bảo vệ việc phát lại từ outbox trong phiên mới. [ADR 0001](adr/0001-kafka-client-and-partitioner.md), [cấu hình producer](https://kafka.apache.org/42/configuration/producer-configs/) (14/12/2026).
- **D.** [Hai projector](../src/projector/main.ts#L9) cùng group, phân công range, session 6 s, heartbeat 1 s; khi một instance mất, group phân công lại. [Consumer](https://kafka.apache.org/42/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html) và [cấu hình group](https://kafka.apache.org/42/configuration/consumer-configs/) (đọc 14/12/2026). Mỗi projector kiểm inbox và version, cập nhật tổng theo chênh lệch. Offset tiếp theo chỉ được ghi sau DB. [ADR 0003](adr/0003-at-least-once-with-idempotent-consumer.md).
- **E.** Poison hoặc gap thử lại có giới hạn, sau đó gửi DLT, ghi dlt_records, commit offset. Phần sau của partition đi tiếp; đơn bị lỗi cần redrive theo thứ tự. [ADR 0004](adr/0004-poison-messages-to-dlt.md).
- **F.** [Relay ghi lại snapshot](../src/relay/order-state.ts#L6) theo key, huỷ thì gửi tombstone. Cleaner chỉ làm việc bất đồng bộ trên phần đủ điều kiện; không dùng log này như lịch sử thay đổi. [Thiết kế log compaction](https://kafka.apache.org/42/design/design/) và [topic configs](https://kafka.apache.org/42/configuration/topic-configs/) (đọc 14/12/2026).

## Hợp đồng topic

`r` là 8 ký tự đầu UUID của run, duy nhất trong các run còn lưu. Tên được lập ở [topics.ts](../src/shared/topics.ts#L1), cấu hình ở [createTopics](../src/shared/kafka.ts#L26). Mọi topic có replication factor 1. Producer đặt tường minh `murmur2_random` (Murmur2 tương thích Java cho key UTF-8 khác null; [ADR 0001](adr/0001-kafka-client-and-partitioner.md)). Không thay số partition hoặc chuẩn hoá lại key khi đọc.

| Topic | Partition | Key | Value | cleanup.policy |
|---|---:|---|---|---|
| ko.<r>.orders | 3 | orderId, chuỗi UUID UTF-8 | OrderEvent JSON | delete |
| ko.<r>.orders.dlt | 1 | key gốc, dự phòng eventId | payload lỗi gốc | delete |
| ko.<r>.order-state | 3 | orderId | OrderEvent đầy đủ, null khi huỷ | compact |

[OrderEvent](../src/shared/events.ts#L1): eventId và orderId là UUID, type là order.created, order.updated hoặc order.cancelled, shop là tên miền giả, version bắt đầu ở 1, occurredAt là ISO UTC, data gồm status và totalCents (số nguyên, cent). Header chuỗi: event-id, event-type, run-id. DLT thêm source-topic, source-partition, source-offset, attempts, error. Phải công bố thay đổi schema tại đây trước khi thêm consumer.

Lab 6/7 đọc **orders** bằng group riêng, không dùng chung `projector.<r>`; mỗi sink tự chống trùng theo eventId. Dùng order-state để dựng ảnh hiện tại, không cộng doanh số từ các bản ghi chưa compact. Tên group, topic và toàn bộ dữ liệu hết hạn theo run.

## Quan sát

[API](../src/api/main.ts#L73) trả lag là tổng high watermark trừ offset đã commit cho từng partition orders (chưa commit tính từ 0 trong run mới). LISTEN/NOTIFY chuyển trace live sang SSE, không phải log bền. Test ghi fixture chỉ khi có TRACE_EXPORT_DIR: [recorder](../src/test-support/trace-recorder.ts#L10) đọc DB sau notification rồi mới gọi Kafka admin. Cả hai ảnh có thể đã đi xa hơn event; Kafka có thể trễ hơn DB. Không sửa số liệu để đồng bộ nhân tạo. Bước cuối của T9 ghi nhận trực tiếp quan sát từ consumer kiểm thử.
