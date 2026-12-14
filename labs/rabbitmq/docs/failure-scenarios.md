# Kịch bản lỗi và giới hạn đã biết

| Tình huống | Hành vi mong đợi |
|---|---|
| Topic không có binding phù hợp | Mandatory return trước confirm, API trả lỗi; không đếm xử lý thành công. |
| Worker chết giữa commit DB và ack | RabbitMQ giao lại; cùng queue và message ID chỉ có một bản ghi side effect. |
| Consumer chậm | Prefetch hữu hạn giảm số giao dịch chưa ack bị ghim ở process chậm. |
| Payload được đánh dấu lỗi tạm thời | Confirm vào queue chờ; TTL đẩy trở về topic; quá giới hạn vào parking. |
| Poison bị requeue | RabbitMQ 4.2 tăng số lần giao và đưa vào DLX khi vượt giới hạn. |
| Broker đóng channel | Supervisor mở channel khác; các delivery chưa ack vẫn có thể giao lại. |

## Tái hiện

Từ `labs/rabbitmq` chạy `npm ci` rồi chọn một lệnh. Mỗi ca dùng container thật; route bật lỗi chỉ đăng ký trên API test riêng có `LAB_MODE=true`. Không cần mở cổng broker trong Compose.

| Lệnh | Quan sát cần đối chiếu |
|---|---|
| `npm test -- -t '^T1 '` | Email không tăng độ sâu SMS hay webhook. Queue probe bắt `order.#`. Fanout nhận cả hai key; direct chỉ khớp `ops.inspect`. |
| `npm test -- -t '^T2 '` | `consumer-crash-before-ack` làm process thứ nhất thoát mã 23 sau commit. Process thứ hai nhận `redelivered=true`; `duplicate_skipped=1` và đúng một dòng DB. |
| `npm test -- -t '^T3 '` | `slow-consumer:6500` giữ delivery trên consumer A. So tỷ lệ trong 100 message ở prefetch 1 và 0; quan sát `slowOpen` từ số sự kiện giao trừ số đã ack ở thời điểm nhận đủ 100. |
| `npm test -- -t '^T4 '` | `consumer-fail:<id>:1` hết lỗi sau nấc 250 ms. Với 3 lần lỗi, qua hai nấc 250/750 ms rồi parking. Từng nấc kiểm `expired` đúng queue; lần cuối có `rejected`. |
| `npm test -- -t '^T5 '` | `poison:<id>`: bộ đếm giao 0→4, sau đó parking có `delivery_limit`; không ghi hiệu ứng. |
| `npm test -- -t '^T6 '` | Không có binding: `returned_unroutable`, HTTP 422, `unroutable=1`, không cộng vào `confirmed` của API. |
| `npm test -- -t '^T7 '` | Đầu tiên kiểm thứ tự các dòng DB khi prefetch=1. Sau đó dùng reader riêng giữ ba delivery, nack-requeue bản giữa và xử lý bản thứ ba trước bản giao lại. Thứ tự ack là 1,3,2; không kết luận mọi lần requeue đều đảo thứ tự. |
| `npm test -- -t '^T8 '` | `close-channel-before-ack` kiểm thụ động queue không tồn tại. Broker đóng channel, process còn sống, channel mới nhận lại bản chưa ack. |
| `npm test -- -t '^T9 '` | Docker Compose không có host binding cho PostgreSQL và RabbitMQ. Tắt chế độ lab thì route lỗi trả 404 và `LAB_BUG` không đổi hành vi. |

[Script đối chứng](../scripts/check-guards.sh) bật từng `LAB_BUG` trong tiến trình kiểm thử riêng rồi bắt buộc đúng test thất bại với dấu hiệu mong đợi. Riêng `without-dlx` thay đường retry/parking của lỗi hữu hạn bằng nack requeue ngay, không xóa cấu hình DLX của broker. Nó làm T4 ghi nhận 0 bản parking, không dùng một vòng lặp vô hạn để kiểm chứng.

## Giới hạn đã biết

- Đây là lab mô phỏng; **không gửi email, SMS hay webhook thật**. Không chứng minh exactly-once ở hệ thống ngoài Postgres.
- Broker đơn node; quorum queue không có nhân bản. Không triển khai federation hay shovel.
- TTL + DLX làm số queue tăng theo số nấc trễ; thời điểm hết TTL không phải lịch xử lý chính xác. Dead-letter mặc định là **at-most-once**.
- Management counters lấy mẫu bất đồng bộ, có thể phản ánh sau event; không thay thế kiểm tra DB.
- FIFO đơn giản trên một consumer không bảo đảm thứ tự side effect khi có nhiều message in flight hoặc requeue. Muốn có thứ tự theo key, cân nhắc single active consumer theo shard hoặc consistent hash exchange, không cài plugin trong lab.
- API không tự rebind publisher sau khi kết nối mất; health chuyển không sẵn sàng và cần khởi động lại API. Consumer có vòng khôi phục riêng.
- Sau ack broker không giữ lịch sử để đọc lại bằng offset như Kafka. Muốn replay phải có nguồn riêng.
- Mất kết nối publisher có thể để trạng thái chưa biết; không coi lời báo lỗi là bằng chứng broker chưa nhận.

Nguồn: [Queues 4.2](https://www.rabbitmq.com/docs/4.2/queues), [Confirms 4.2](https://www.rabbitmq.com/docs/4.2/confirms), [Quorum 4.2](https://www.rabbitmq.com/docs/4.2/quorum-queues), [DLX 4.2](https://www.rabbitmq.com/docs/4.2/dlx), [TTL 4.2](https://www.rabbitmq.com/docs/4.2/ttl), đọc 14/12/2026.
