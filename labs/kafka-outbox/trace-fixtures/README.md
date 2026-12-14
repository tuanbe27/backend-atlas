# Sáu trace của Lab 5 · Kafka outbox

Nguồn: [run 49175242391](https://github.com/tuanbe27/backend-atlas/actions/runs/49175242391), job `test`, artifact `trace-fixtures-kafka-outbox`, commit code [`056168dc640ccedb422f6876f1e08be51b3a9a5a`](https://github.com/tuanbe27/backend-atlas/commit/056168dc640ccedb422f6876f1e08be51b3a9a5a).
Chép nguyên byte từ artifact, không sửa tay. Đối chiếu bằng `sha256sum ko-*.json` trong thư mục này. Muốn thử ghi lại, đặt `TRACE_EXPORT_DIR` sang một thư mục trống khác trước khi chạy `npm run trace:export` ở thư mục lab. Mỗi lượt tạo runId và thời điểm mới.

| Fixture | Tên test | Số bước | Byte | SHA-256 |
|---|---|---:|---:|---|
| `ko-compaction.json` | `T9: compaction keeps the latest state and honours the cancellation tombstone` | 534 | 1815914 | `37ef6aac8f8e1e2f5ed2757cf49883f4720cbca0861e8213ea3fd8e1f1b9fefc` |
| `ko-key-ordering.json` | `T4 fixture: two keys with five updates each` | 62 | 582779 | `32b36113203601975b5d89ccc2614fb47c6dea56a610df15d4ce22f546baea1c` |
| `ko-outbox.json` | `fixture ko-outbox: T1 with five orders then T2 with ten orders` | 82 | 1320440 | `28fbb887c5bee14eb9c546417d4377675b3f2d403753eff071b4c82dd22735c8` |
| `ko-poison.json` | `T8: poison is dead-lettered before ten later orders on the same partition` | 59 | 777412 | `2a7b856924895a87d43089e095e7d8ca9ca334ad9bca270ceb8f08b578016465` |
| `ko-rebalance.json` | `T6 fixture: rebalance with 12 orders` | 69 | 968512 | `b5e775a9eae7c0de1ca460b9646e538f04d5fb84f92633dc45b19f7343b01c5e` |
| `ko-relay-duplicate.json` | `T3: a relay crash after ack replays the same event without charging the shop twice` | 12 | 53872 | `e51bfcd53a6977623e73f89d446f852d09652702baa2d6515daddf3902998382` |

## Phạm vi ảnh chụp

Chỉ `ko-compaction` dùng JSON không thụt dòng và khai báo `snapshotScope`. Chỉ giữ orders có order_id = event.orderId và outbox có event_id = event.eventId. Thiếu khoá thì bảng tương ứng trống. dbCounts đếm toàn run trước khi lọc; outboxPending đếm dòng có published_at = null.
Một đơn có thể có nhiều phiên bản: lọc outbox theo eventId tránh lặp lịch sử các phiên bản cũ. Hai tổng `dbCounts.orders` và `dbCounts.outbox` cũng lấy từ cùng lần đọc DB. Bốn bảng còn lại, metrics, Kafka và toàn bộ event đều được giữ. Năm fixture khác giữ trọn sáu bảng.

Các bước theo thứ tự nhận thông báo, không nhất thiết là thứ tự nhân quả. Kafka đọc sau DB. Cả hai có thể trễ so với event; `kafkaReadAttempts > 1` đánh dấu lần đọc Kafka phải thử lại, không phải dùng lại ảnh cũ. Xem [giới hạn](../docs/failure-scenarios.md#giới-hạn-đã-biết).
