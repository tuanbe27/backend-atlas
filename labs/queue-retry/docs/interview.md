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
   - Trade-off: phải đảm bảo idempotency để redrive nhiều lần không ghi side effect lặp, và redrive phải xoá job khỏi DLQ (xem câu 12).

5. **Vì sao job phải idempotent?**
   - Ngắn: vì at-least-once delivery — job có thể chạy nhiều lần (retry/stalled/trùng/redrive).
   - Bấm: gửi cùng `orderId` 20 lần song song, vẫn 1 effect (kịch bản 4).
   - Trade-off: cần chọn key idempotency ổn định; thêm unique constraint + ON CONFLICT.

6. **Lock và stalled job trong BullMQ là gì?**
   - Ngắn: worker giữ lock khi xử lý; nếu không gia hạn (worker chết), hết `lockDuration` job bị đánh dấu stalled và về lại queue.
   - Bấm: `failMode=crash-after-write` để thấy worker ghi rồi chết → stalled → xử lý lại (kịch bản 6).
   - Trade-off: lock được tự gia hạn trong lúc job chạy, nên job chờ I/O lâu không bị stalled; `lockDuration` ngắn chỉ nguy hiểm khi event loop bị chặn (CPU, code đồng bộ, GC dài) hoặc mất Redis lâu hơn `lockDuration`. Lock dài thì job của worker chết thật lâu được nhận lại.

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

12. **Redrive bị gọi hai lần, hoặc hai request cùng lúc, thì sao?** (bug thật đã gặp trong lab, PR P5-2)
    - Ngắn: bản đầu redrive tạo job mới với `jobId` ngẫu nhiên và không xoá job khỏi DLQ, nên redrive lần hai (hoặc hai request đồng thời) chạy lại cùng order. `ON CONFLICT` giữ DB đúng 1 effect nên test cũ không bắt được — nhưng order vẫn bị xử lý hai lần, và nếu side effect là gọi ra ngoài thì đã lặp thật. Sửa bằng 3 việc:
      1. `jobId` cố định suy ra từ id job DLQ (`redrive-<dlqJobId>`, thay `:` vì BullMQ 6 giới hạn dấu `:` trong custom id) — BullMQ bỏ qua `add` trùng `jobId`, nên gọi lại bao nhiêu lần cũng chỉ có 1 job.
      2. Thứ tự `UPDATE orders → 'queued'` (chỉ khi còn `dead`) → `queue.add` → `job.remove()`: lỗi ở bước nào thì job vẫn còn trong DLQ để redrive lại, và job mới chết nhanh cũng không bị `UPDATE` đè trạng thái `dead`.
      3. `job.remove()` lỗi (request kia đã xoá trước) thì log rồi đi tiếp, không fail cả lượt.
    - Bấm: redrive cùng một order 2 lần liên tiếp, hoặc 2 request song song → 1 event `completed`, 1 effect, DLQ rỗng. Test: "redriving twice processes the order once…" và "redriving concurrently creates one job…" trong `src/order-flow.integration.test.ts`.
    - Trade-off: `jobId` cố định chỉ chặn trùng khi job cũ còn trong Redis (`removeOnComplete: { count: 100 }`); hai request đồng thời vẫn cùng phát event `redriven` và cùng trả `redriven: [orderId]` dù chỉ có 1 job. Bài học chung: **"DB chỉ có 1 effect" không chứng minh "chỉ xử lý 1 lần"** — phải assert cả số job/số event, không chỉ trạng thái cuối trong DB.
    - Interview answer (EN): My first redrive used a random job ID and never removed the DLQ entry, so redriving twice, or two concurrent redrive requests, processed the same order again. The database still showed one effect thanks to `ON CONFLICT`, which is exactly why the existing test missed it. I fixed it with a deterministic job ID derived from the DLQ job, so BullMQ ignores duplicate adds; I reset the order and enqueue before removing the DLQ entry, so a failure at any step leaves it safe to retry. The lesson I took away: one row in the database doesn't prove the work ran once, so tests should also assert how many jobs actually ran.
