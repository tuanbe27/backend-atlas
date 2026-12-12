# Patterns — Queue & Retry (BullMQ)

## 1. Idempotency (job chạy nhiều lần, side effect ghi một lần)

- **Khi nào dùng**: worker có thể nhận cùng job nhiều lần (retry, stalled, trùng, redrive).
- **Cách làm trong lab**: `UNIQUE(run_id, order_id)` + `INSERT ... ON CONFLICT DO NOTHING` + transaction.
- **Trade-off**: cần một key idempotency ổn định; phải giữ key trong suốt vòng đời job.

## 2. Retry + exponential backoff

- **Khi nào dùng**: lỗi tạm thời (DB nghẽn, network chập chờn).
- **Cách làm**: `attempts: 4`, `backoff: { type: 'exponential', delay: 500 }`.
- **Trade-off**: tăng độ phục hồi nhưng kéo dài thời gian xử lý và có thể làm tăng tải khi hệ thống đang nghẽn.

## 3. Dead-letter queue + redrive

- **Khi nào dùng**: lỗi liên tục (poison message) — không để job retry vô hạn.
- **Cách làm**: hết `attempts` → đẩy sang `orders-dlq`, đặt `orders.status='dead'`; redrive tạo job mới.
- **Trade-off**: cần cơ chế xem + redrive an toàn; DLQ không tự xử lý được nếu không ai để ý.

## 4. Transaction quanh side effect + cập nhật trạng thái

- **Khi nào dùng**: khi ghi side effect và cập nhật trạng thái phải "cùng sống cùng chết".
- **Cách làm**: `BEGIN; INSERT effect; UPDATE orders; COMMIT`, rollback khi lỗi.
- **Trade-off**: transaction giữ lock DB lâu hơn nếu xử lý chậm.

## 5. Idle/backlog buffer khi worker dừng

- **Khi nào dùng**: tách việc nặng khỏi request, chấp nhận xử lý bất đồng bộ.
- **Cách làm**: API enqueue rồi trả 202/200 ngay; worker xử lý sau.
- **Trade-off**: kết quả không tức thì, cần theo dõi trạng thái; cần hạ tầng worker.

## So sánh BullMQ vs SQS

BullMQ dùng lock/stalled; SQS dùng visibility timeout. Bảng so sánh đầy đủ sẽ nằm ở lab "Tech Decisions" — trong lab này chỉ dùng đúng thuật ngữ BullMQ.
