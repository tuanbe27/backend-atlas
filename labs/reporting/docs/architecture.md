# Kiến trúc

```text
HTTP /events hoặc producer test
  → rp.<run8>.orders (Kafka, 3 partition)
    → reporting.<run8> → giao dịch TimescaleDB / PostgreSQL
    → backfill.<run8>  ↗ cùng hàm ingest
      event_keys → order_events → pending_events / order_state
                     ↳ consumer_offsets      ↳ shop_hourly
                                                 ↓ exporter
                                     batches → warehouse.loads + shop_hourly_v
                                                 ↓
                                         shop_hourly_latest
```

## A. Hợp đồng và thời gian

Theo [Lab 5](../../kafka-outbox/docs/architecture.md), eventId và orderId là UUID, key là orderId, partitioner murmur2_random, header event-id, event-type, run-id. Tên topic riêng rp thay vì ko. [events.ts](../src/shared/events.ts) chép từ cec1cb4; [kafka.ts](../src/shared/kafka.ts), hạ tầng, khung API, test harness, recorder và workflow điều chỉnh theo cùng commit Lab 5, không import lab khác.

Thời điểm nhận (received_at), thời điểm Kafka ghi log và occurredAt có thể khác nhau. Consumer giữ max occurredAt trong run. Watermark bằng max trừ ALLOWED_LATENESS (mili giây, mặc định 600000). Khi cuối bucket ≤ watermark thì chốt; nếu không có bản tin mới watermark không tự tiến. Đây là heuristic, không thể chứng minh đã đủ dữ liệu.

## B. Giao dịch

[ingest](../src/consumer/ingest.ts) khoá run, ghi event_keys và raw, tăng watermark, xử lý version, cập nhật tổng và lưu offset DB trong một transaction. Sau commit, [consumer](../src/consumer/main.ts) mới commit vị trí tiếp theo lên broker. Bản phát lại trùng eventId vẫn cập nhật tiến độ nhưng không đổi doanh thu. Version cũ có eventId mới được giữ trong raw nhưng không áp. Version bị nhảy được lưu bền; khi đủ tiền nhiệm, rút từng bản kế tiếp ngay trong giao dịch.

Đơn luôn thuộc giờ UTC của bản created. Đơn mới cộng một đơn và toàn bộ giá trị; cập nhật chỉ cộng chênh lệch, huỷ trừ giá trị trước đó. Phát sinh sau chốt tạo late_events và tăng revision (khởi đầu 1). Một đơn đến muộn vào giờ chưa có số cũng được tính.

## C. Xuất và phục hồi

[Exporter](../src/exporter/main.ts) định kỳ cố định nội dung batch trước khi ghi. Một transaction nhận batch_id trong warehouse.loads và ghi toàn bộ dòng. Checkpoint ghi trong transaction sau. Nếu chết ở giữa, chạy lại cùng ID và cùng nội dung; nếu đã nạp thì chỉ cần checkpoint. So revision khi checkpoint để không xoá cờ điều chỉnh mới hơn. View lấy revision cao nhất của từng run/shop/giờ, không ghi đè lịch sử.

[Reconcile](../src/consumer/reconcile.ts) tìm biên bị mất do fault và version kẹt sau GAP_TIMEOUT (mặc định 10000 ms). Với skip, lab giữ khoá đơn, giờ bị ảnh hưởng và biên Kafka chứ không giữ payload. Đọc lại theo partition bằng offsetsForTimes từ trước gap, giới hạn tới high tại lúc bắt đầu. Không dùng occurredAt để seek. Không tăng offset consumer chính từ bản backfill. Khi low vượt vị trí cần đọc, report hiện complete=false và trace ghi khoảng thiếu. Xem nguồn và các bảo đảm ở [ADR](adr/0001-reporting.md).

## D. Ghi hình trạng thái

[Recorder](../src/test-support/trace-recorder.ts) nghe NOTIFY, đọc DB sau khi nhận sự kiện, rồi mới truy vấn Kafka. Ảnh có thể đi trước sự kiện hoặc Kafka có thể trễ so với DB. Không sửa số cho khớp. Bản đọc lại dùng assign tường minh nên group có thể có committed offsets nhưng không có thành viên đang tham gia rebalance.
