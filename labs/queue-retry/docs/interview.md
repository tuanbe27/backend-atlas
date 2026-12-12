# Interview Q&A — Queue & Retry (BullMQ)

Format mỗi câu: **trả lời ngắn → bấm kịch bản nào để thấy → trade-off**.

1. **Vì sao đưa công việc ra khỏi request?**
   - Ngắn: để API phản hồi nhanh, không giữ connection cho việc nền; việc nặng chạy bất đồng bộ.
   - Bấm: tạo order và xem API trả `jobId` ngay, trong khi worker xử lý sau (kịch bản 1).
   - Trade-off: kết quả không tức thì, cần queue + worker + theo dõi trạng thái.

2. **Retry để làm gì, và vì sao cần backoff?**
   - Ngắn: retry cho lỗi tạm thời; backoff tránh đập lại quá nhanh làm nghẽn hệ thống.
   - Bấm: `failMode=transient:2` để thấy `retry_scheduled` có delay tăng dần (kịch bản 2).
   - Trade-off: retry tăng khả năng phục hồi nhưng có thể kéo dài và tăng tải.

3. **Khi nào chuyển job sang DLQ?**
   - Ngắn: khi hết `attempts` (lỗi liên tục/poison), không retry vô hạn.
   - Bấm: `failMode=permanent` để thấy `orders.status='dead'` + job vào DLQ (kịch bản 3).
   - Trade-off: cần cơ chế xem + redrive, nếu không DLQ chỉ là "mộ" job.

4. **Redrive an toàn là gì?**
   - Ngắn: tạo job mới từ DLQ về queue chính, cho phép đổi `failMode` (giả lập "đã sửa bug").
   - Bấm: `POST /runs/:id/dlq/redrive` với `failMode=none` (kịch bản 3).
   - Trade-off: phải đảm bảo idempotency để redrive nhiều lần không ghi side effect lặp.

5. **Vì sao job phải idempotent?**
   - Ngắn: vì at-least-once delivery — job có thể chạy nhiều lần (retry/stalled/trùng/redrive).
   - Bấm: gửi cùng `orderId` 20 lần song song, vẫn 1 effect (kịch bản 4).
   - Trade-off: cần chọn key idempotency ổn định; thêm unique constraint + ON CONFLICT.

6. **Lock và stalled job trong BullMQ là gì?**
   - Ngắn: worker giữ lock khi xử lý; nếu không gia hạn (worker chết), hết `lockDuration` job bị đánh dấu stalled và về lại queue.
   - Bấm: `failMode=crash-after-write` để thấy worker ghi rồi chết → stalled → xử lý lại (kịch bản 6).
   - Trade-off: `lockDuration` ngắn thì phát hiện stall nhanh nhưng job lâu có thể bị coi là stalled nhầm.

7. **Transaction quanh side effect + cập nhật trạng thái để làm gì?**
   - Ngắn: đảm bảo "ghi side effect" và "cập nhật trạng thái" cùng thành công hoặc cùng rollback.
   - Bấm: failMode nội bộ `throw-after-insert` → effect bị rollback, DB sạch.
   - Trade-off: transaction giữ lock DB lâu hơn nếu xử lý chậm.

8. **Worker dừng giữa chừng thì sao?**
   - Ngắn: job nằm chờ trong queue (backlog), bật lại worker thì xử lý tiếp.
   - Bấm: dừng worker, tạo 5 order, bật lại → drain hết (kịch bản 5).
   - Trade-off: backlog có thể tăng nếu worker chết lâu; cần giám sát độ dài queue.

9. **Structured log + correlationId để làm gì?**
   - Ngắn: nối một request xuyên suốt API → queue → worker → DB để dễ trace.
   - Bấm: grep `correlationId` trong log API và worker thấy cùng một id.
   - Trade-off: cần thêm field vào mọi log; lợi ích lớn khi hệ thống nhiều thành phần.

10. **Rate limit / kill switch bảo vệ demo public thế nào?**
    - Ngắn: giới hạn tốc độ, số order/run, và kill switch tắt endpoint ghi khi cần.
    - Bấm: set `LIVE_LAB_ENABLED=false` → POST trả 503; vượt 20 order/run → 429.
    - Trade-off: giới hạn quá chặt thì demo kém mượt; phải chọn ngưỡng hợp lý.

11. **BullMQ khác SQS ở cơ chế nhận/retry thế nào?**
    - Ngắn: BullMQ dùng lock/stalled; SQS dùng visibility timeout + `DeleteMessage`.
    - Bấm: kịch bản 6 cho thấy lock/stalled (không phải "visibility timeout").
    - Trade-off: BullMQ tự quản (Redis), SQS là dịch vụ quản lý sẵn; chọn theo hạ tầng và nhu cầu.
