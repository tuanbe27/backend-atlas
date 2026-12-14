# Kịch bản lỗi

Từ thư mục lab, dùng Node 24 và Docker, chạy `npm ci` một lần. Mỗi lệnh bên dưới dựng container test thật, dùng HTTP và chạy tiến trình relay/projector độc lập. Có thể xem hợp đồng và tài liệu gốc ở [kiến trúc](architecture.md).

| Phần | Lệnh | Bằng chứng mong đợi |
|---|---|---|
| A | `npm test -- -t '^T1:'` | Lỗi sau INSERT rollback cả hai bảng, 20 lần thành công chỉ tạo 20 event. |
| B | `npm test -- -t '^T(2|3|5):'` | Năm lỗi gửi, crash sau ack và SIGKILL leader: không mất event, không cộng hai lần, đúng một lần chuyển relay. |
| C | `npm test -- -t '^T4:|^stale'` | 3 key × 31 version, không đảo thứ tự; event cũ bỏ qua, gap không ghi inbox và đi DLT. |
| D | `npm test -- -t '^T(6|7):'` | Sau DB: B nhận lại, inbox bỏ trùng. Trước DB: khởi động lại xử lý được, lag về 0. |
| E | `npm test -- -t '^T8:'` | Cùng partition: 1 DLT ở lần 3, 2 lần retry, 10 đơn sau được áp dụng. |
| F | `npm test -- -t '^T9:'` | Sau 106 thay đổi còn 4 trạng thái hiện hành và có thể còn tombstone. |
| Hạ tầng | `npm test -- -t '^T10:'` | Tắt lab mode: route 404, bỏ qua fault env có cảnh báo, chặn vượt hạn mức và dọn run, group, topic. |

### T9 kiểm tra điều gì?

[Broker test](../src/test-support/infrastructure.ts) đặt log.cleaner.backoff.ms=100. [Topic test](../src/shared/kafka.ts#L26) đặt segment.ms=500, min.cleanable.dirty.ratio=0.01, min.compaction.lag.ms=0 và delete.retention.ms=5000. Compose không dùng các giá trị tăng tốc này. [Cấu hình broker](https://kafka.apache.org/42/configuration/broker-configs/), [topic](https://kafka.apache.org/42/configuration/topic-configs/) và [thiết kế compaction](https://kafka.apache.org/42/design/design/) đọc 14/12/2026.

[T9](../src/compaction.integration.test.ts) cố định high watermark sau khi 106 thay đổi đã được ack và đối chiếu topic lịch sử. Ở vòng poll thứ hai, thêm đúng một marker kiểm thử có header test-only vào mỗi partition đã có dữ liệu để cuộn segment cuối. Xác nhận marker ở đúng offset đã chốt rồi chỉ bỏ các offset marker khỏi phép so. Mỗi lần đọc dùng consumer mới đọc từ low watermark đến EOF; không suy số bản ghi từ hiệu offset vì có lỗ sau compaction. Poll 1 giây, giới hạn 90 giây; ghi rõ tombstone còn hay đã hết hạn. Không tự gộp các bản ghi thay cho cleaner.

## Giới hạn đã biết

- Một node KRaft và replication.factor=1: không minh hoạ ISR nhiều replica, lợi ích của acks=all so với ack leader hoặc mất broker.
- Polling có độ trễ; không có CDC. Một relay hoạt động giới hạn throughput. Publish hai topic rồi đánh dấu không phải một giao dịch phân tán.
- Một version vào DLT có thể khiến các version sau gặp version_gap. Cần [redrive thủ công](adr/0004-poison-messages-to-dlt.md) trước khi run hết hạn.
- Cleaner không chạy tức thì. Consumer mới có thể thấy nhiều bản cho một key ở segment chưa compact. Đọc muộn có thể không thấy tombstone.
- Không có schema registry. Tương thích dựa vào [Hợp đồng topic](architecture.md#hợp-đồng-topic). Dữ liệu mô phỏng, không dùng cho đơn thật.
- Không có xác thực cho API cục bộ. Cổng chỉ bind loopback; không triển khai lab lên Internet.
- T9 mới quan sát `tombstone: retained`, chưa quan sát tombstone bị xoá sau `delete.retention.ms=5000`. Đây không phải hạn xoá chính xác. [Topic test](../src/shared/kafka.ts) dùng `cleanup.policy=compact`, `segment.ms=500`, `min.cleanable.dirty.ratio=0.01`, `min.compaction.lag.ms=0`; [broker test](../src/test-support/infrastructure.ts) đặt `log.cleaner.backoff.ms=100`.
- Khi group đang rebalance, `listGroups` có thể trả về trạng thái chưa ổn định. [Bộ đọc Kafka](../src/shared/kafka.ts) báo `Group assignment in transition` thay vì dùng phân công dở dang. Nó đọc lại toàn bộ snapshot tối đa 25 lần sau lần đầu (dừng khi lần lỗi chạm 12 giây hoặc lần 26), chờ 100, 200, 300, 400 rồi 500 ms mỗi lần. Hết lượt thì export thất bại, không ghi Kafka rỗng. Trong fixture, `kafkaReadAttempts > 1` cho biết bước đã phải đọc lại Kafka sau khi chụp DB. Ngay cả khi không thử lại, cả hai ảnh vẫn có thể trễ so với event.
