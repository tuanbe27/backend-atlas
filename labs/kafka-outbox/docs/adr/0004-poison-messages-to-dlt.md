# 0004 — Giới hạn retry, chuyển sang DLT

## Bối cảnh

Một payload không thể áp dụng có thể giữ cả partition. T8 chọn 11 UUID cùng partition theo Murmur2, ép bản đầu lỗi rồi kiểm 10 đơn sau vẫn vào projection.

## Quyết định

[Handler](../../src/projector/handle.ts#L50) thử MAX_ATTEMPTS lần (mặc định ba lần, đợi 100 và 200 ms trước hai lần thử lại). [deadLetter](../../src/projector/handle.ts#L26) đợi Kafka ack, lưu dlt_records và phát trace, rồi [vòng consumer](../../src/projector/main.ts#L44) mới commit offset kế tiếp. Header giữ topic, partition và offset gốc, event-id, event-type, run-id, attempts và mã lỗi đã rút gọn. Nếu DLT không gửi được thì không commit. Xem [manual offset control](https://kafka.apache.org/42/javadoc/org/apache/kafka/clients/consumer/KafkaConsumer.html), đọc 14/12/2026.

## Phương án đã cân nhắc

Retry vô hạn giữ thứ tự nhưng chặn các đơn khác cùng partition. Bỏ qua rồi commit không có bằng chứng để phục hồi. Dừng cả process làm gián đoạn các partition còn lại.

## Hệ quả

Một đơn đã vào DLT có thể kéo các version sau vào version_gap. DLT topic và Postgres không nguyên tử; nếu chết giữa hai bước có thể có hai bản trên topic, dù DB chỉ giữ một dòng mỗi event. Khi redrive thủ công: đối chiếu event-id và toạ độ nguồn với dlt_records, sửa nguyên nhân, kiểm tra projection và processed_events, phát lại lên orders đúng key, cùng eventId theo version tăng dần từ version còn thiếu. Kiểm tra version và lag sau từng lần trước khi chuyển tiếp. Không xoá inbox hay tua offset cả group. Lab không có endpoint redrive tự động.
