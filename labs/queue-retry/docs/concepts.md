# Concepts — Queue & Retry (BullMQ)

Từ điển thuật ngữ dùng trong lab, theo đúng ngữ nghĩa BullMQ (không dùng thuật ngữ của SQS cho BullMQ).

| Thuật ngữ | Nghĩa |
|---|---|
| **Queue** | Nơi lưu các job chờ xử lý. Trong lab có `orders` (chính) và `orders-dlq` (dead-letter). |
| **Job** | Một đơn vị việc. Payload gồm `runId`, `orderId`, `correlationId`, `failMode`. |
| **Worker** | Tiến trình lấy job từ queue và chạy processor. Có `concurrency` (số job xử lý song song). |
| **Processor** | Hàm xử lý một job. Trong lab: insert `order_effects` + update `orders.status` trong một transaction. |
| **Lock** | BullMQ đánh dấu job đang được worker xử lý bằng một lock (khoá) có thời hạn. Worker phải gia hạn lock (`lockRenewTime`). |
| **Stalled** | Job bị coi là "kẹt" khi lock hết hạn mà worker không gia hạn (ví dụ worker chết giữa chừng). BullMQ chuyển nó về `wait` để xử lý lại. |
| **lockDuration** | Thời hạn lock (ms). Lab đặt ngắn (5s) để dễ quan sát stalled. |
| **stalledInterval** | Chu kỳ quét tìm job stalled. |
| **Attempts** | Số lần thử tối đa một job (`attempts`). Lab dùng 4. |
| **Backoff** | Khoảng delay trước khi retry. Lab dùng exponential 500ms. |
| **Idempotency** | Job có thể chạy nhiều lần nhưng side effect chỉ ghi một lần. Lab dùng `UNIQUE(run_id, order_id)` + `ON CONFLICT DO NOTHING`. |
| **DLQ** | Dead-letter queue: nơi chứa job đã hết số lần thử. Redrive đưa job về queue chính. |
| **Trace event** | Sự kiện mô tả từng bước (`enqueued`, `started`, `retry_scheduled`, `effect_written`, ...), được stream qua SSE. |

## Invariant cốt lõi

> Với mỗi `(run_id, order_id)`, bảng `order_effects` có **tối đa 1 dòng**, dù job được giao bao nhiêu lần (retry, stalled, trùng, redrive).

Cơ chế bảo vệ invariant:
1. `UNIQUE(run_id, order_id)` ở DB (chặn tầng cuối).
2. `INSERT ... ON CONFLICT DO NOTHING` (idempotent insert).
3. Insert + update nằm trong **một transaction** (không để side effect "nửa vời").

## Ghi chú BullMQ vs SQS

BullMQ dùng **lock / stalled job**, không có "visibility timeout" hay "ApproximateReceiveCount" như SQS. Trong lab này không dùng thuật ngữ SQS cho BullMQ; bản so sánh SQS (ElasticMQ) sẽ làm ở lab riêng.
