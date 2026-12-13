# 0003 — Giao lại được, áp dụng một lần trong Postgres

## Bối cảnh

Một bản tin có thể xuất hiện hai lần do relay chết (T3), hoặc được giao lại sau rebalance vì process chết sau DB commit nhưng trước offset commit (T6). Commit offset trước DB lại làm mất bản tin nếu chết giữa hai bước (T7).

## Quyết định

- [Consumer](../../src/projector/main.ts#L9) tắt cả auto commit lẫn auto offset store, xử lý một message mỗi lượt và chỉ [commit offset + 1](../../src/projector/main.ts#L44) sau khi handler thành công. Callback phân công và thu hồi ghi instanceId. Offset đã commit là vị trí đọc tiếp, không phải số lượng record. Xem [KafkaConsumer: manual commits, rebalancing](https://kafka.apache.org/42/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html), [consumer configs](https://kafka.apache.org/42/configuration/consumer-configs/) và [librdkafka](https://github.com/confluentinc/librdkafka/blob/master/CONFIGURATION.md), đọc 14/12/2026.
- [Giao dịch projection](../../src/projector/project.ts#L19) dùng khoá (run, consumer, eventId). Trùng thì tăng duplicate_skipped mà không cộng lại tiền. Version phải bằng version hiện tại + 1 (lần đầu bằng 1); cũ thì tăng stale_skipped; nhảy cóc thì rollback cả inbox và [retry](../../src/projector/handle.ts#L50). Không được dùng bản mới để lấp lỗ hổng: có thể bỏ sót một thay đổi trạng thái mà consumer khác cần và mất cơ hội redrive theo thứ tự. Cancel giữ version cuối nhưng trừ đóng góp khỏi tổng.

## Phương án đã cân nhắc

Kafka transactions cho phép gộp consume → produce và offset trong phạm vi Kafka với consumer đọc committed; không tự đưa transaction Postgres vào cùng commit. Xem [Apache Kafka, message delivery semantics](https://kafka.apache.org/42/design/design/) và [KafkaProducer, transactions](https://kafka.apache.org/42/javadoc/org/apache/kafka/clients/producer/KafkaProducer.html), đọc 14/12/2026. Sink ở đây là Postgres, nên vẫn cần cơ chế chống trùng tại sink.

## Hệ quả

Tốn thêm bảng và I/O. Tính duy nhất chỉ áp dụng cho hiệu ứng trong giao dịch DB của run còn sống. Trace và số lần giao có thể tăng khi giao lại. Sau ngưỡng retry, gap đi DLT thay vì kẹt cả partition.
