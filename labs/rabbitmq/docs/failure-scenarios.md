# Kịch bản lỗi và giới hạn đã biết

| Tình huống | Hành vi mong đợi |
|---|---|
| Topic không có binding phù hợp | Mandatory return trước confirm, API trả lỗi; không đếm xử lý thành công. |
| Worker chết giữa commit DB và ack | RabbitMQ giao lại; cùng queue và message ID chỉ có một bản ghi side effect. |
| Consumer chậm | Prefetch hữu hạn giảm số giao dịch chưa ack bị ghim ở process chậm. |
| Payload được đánh dấu lỗi tạm thời | Confirm vào queue chờ; TTL đẩy trở về topic; quá giới hạn vào parking. |
| Poison bị requeue | RabbitMQ 4.2 tăng số lần giao và đưa vào DLX khi vượt giới hạn. |
| Broker đóng channel | Supervisor mở channel khác; các delivery chưa ack vẫn có thể giao lại. |

## Giới hạn đã biết

- Đây là lab mô phỏng; **không gửi email, SMS hay webhook thật**. Không chứng minh exactly-once ở hệ thống ngoài Postgres.
- Broker đơn node; quorum queue không có nhân bản. Không triển khai federation hay shovel.
- TTL + DLX làm số queue tăng theo số nấc trễ; thời điểm hết TTL không phải lịch xử lý chính xác. Dead-letter mặc định là **at-most-once**.
- Management counters lấy mẫu bất đồng bộ, có thể phản ánh sau event; không thay thế kiểm tra DB.
- FIFO đơn giản trên một consumer không bảo đảm thứ tự side effect khi có nhiều message in flight hoặc requeue. Muốn có thứ tự theo key, cân nhắc single active consumer theo shard hoặc consistent hash exchange, không cài plugin trong lab.
- API không tự rebind publisher sau khi kết nối mất; health chuyển không sẵn sàng và cần khởi động lại API. Consumer có vòng khôi phục riêng.
- Sau ack broker không giữ lịch sử để đọc lại bằng offset như Kafka. Muốn replay phải có nguồn riêng.
- Mất kết nối publisher có thể để trạng thái chưa biết; không coi lời báo lỗi là bằng chứng broker chưa nhận.

Nguồn: [Confirms 4.2](https://www.rabbitmq.com/docs/4.2/confirms), [Quorum 4.2](https://www.rabbitmq.com/docs/4.2/quorum-queues), [DLX 4.2](https://www.rabbitmq.com/docs/4.2/dlx), [TTL 4.2](https://www.rabbitmq.com/docs/4.2/ttl), đọc 14/12/2026.
