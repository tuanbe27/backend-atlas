# Failure Scenarios — Queue & Retry (BullMQ)

Mỗi kịch bản gồm: cách gây, điều quan sát, invariant, test chứng minh.

## 1. Luồng thành công

- **Cách gây**: `POST /runs` rồi `POST /runs/:id/orders` với `failMode=none`.
- **Quan sát**: SSE theo thứ tự `enqueued → started → effect_written → completed`; `orders.status='done'`, đúng 1 effect.
- **Invariant**: 1 order → 1 effect.
- **Test**: `src/order-flow.integration.test.ts` → "processes an order and emits the success trace sequence".

## 2. Lỗi tạm thời → retry

- **Cách gây**: `POST /runs/:id/orders` với `failMode=transient:2`.
- **Quan sát**: 2 lần fail (`retry_scheduled` có attempt/delay), lần 3 thành công; `orders.attempts=3`, 1 effect.
- **Invariant**: side effect chỉ ghi khi thành công cuối cùng.
- **Test**: `src/order-flow.integration.test.ts` → "retries transient failures and succeeds on the final attempt".

## 3. Lỗi liên tục → DLQ → redrive

- **Cách gây**: `POST /runs/:id/orders` với `failMode=permanent`.
- **Quan sát**: `orders.status='dead'`, 0 effect, 1 job trong `orders-dlq`; `GET /runs/:id/dlq` thấy job. `POST /runs/:id/dlq/redrive` với `failMode=none` → `done` + 1 effect; redrive lần 2 vẫn 1 effect.
- **Invariant**: không side effect lặp khi redrive.
- **Test**: `src/order-flow.integration.test.ts` → "dead-letters a permanent failure and redrives safely".

## 4. Job trùng

- **Cách gây**: gửi cùng `orderId` nhiều lần (kể cả song song).
- **Quan sát**: đúng 1 effect, các lần sau `effect_duplicate_skipped`.
- **Invariant**: tối đa 1 dòng `order_effects` cho mỗi `(run_id, order_id)`.
- **Test**: `src/order-flow.integration.test.ts` → "keeps one effect across 20 concurrent enqueues..." và "does not overwrite attempts when a duplicate job retries after success".

## 5. Worker dừng → backlog

- **Cách gây**: dừng worker, tạo vài order, bật worker lại.
- **Quan sát**: order nằm chờ trong queue (backlog), worker bật lại xử lý hết.
- **Invariant**: job không bị mất khi worker tạm dừng.
- **Test**: `src/worker-lifecycle.integration.test.ts` → "drains the backlog after the worker restarts".

## 6. Worker chết sau khi ghi DB (crash-after-write)

- **Cách gây**: `POST /runs/:id/orders` với `failMode=crash-after-write`.
- **Quan sát**: worker ghi effect rồi `process.exit(1)`; lock hết hạn → job **stalled** → worker restart xử lý lại → nhờ idempotency vẫn 1 effect.
- **Invariant**: side effect vẫn đúng 1 lần dù job chạy lại.
- **Test**: `src/worker-lifecycle.integration.test.ts` → "recovers a crash-after-write job with one effect".

## Ghi chú thêm

- Transaction (rollback khi throw sau INSERT) được chứng minh bởi test "rolls back the effect when the worker throws after insert" trong `src/order-flow.integration.test.ts`.

---

## Giới hạn đã biết

Phần này ghi rõ những chỗ lab **cố ý** làm đơn giản hoặc chưa làm, để người đọc không suy ra sai sang production. Mọi mốc thời gian dưới đây là **minh hoạ** (không phải số đo production). Lab 1 chỉ chạy BullMQ + Postgres + Redis cục bộ.

### G1. Dead-letter nằm trong `worker.on('failed')` (in-memory)

#### 1) Tình huống cụ thể (minh hoạ)

- `t=0 ms`: job `permanent` thử lần cuối và throw; BullMQ chuyển job sang **failed set**.
- `t=1 ms`: worker bắt đầu chạy handler `failed` nhưng **chưa** kịp gọi `dlq.add`.
- `t=2 ms`: tiến trình worker bị OOM/kill/`SIGKILL` — handler không có cơ hội chạy xong.
- `t=5 s`: lock hết hạn; job đã nằm trong failed set nhưng **không** có bản sao trong `orders-dlq`.
- `t=1 phút`: `orders.status` vẫn là `queued` (hoặc trạng thái cũ), không phải `dead`.

#### 2) Hậu quả thấy được (DB / queue / UI)

- Queue: `bull:orders:failed` có job, `orders-dlq` rỗng → `GET /runs/:id/dlq` không trả job.
- DB: `orders.status <> 'dead'`, `orders.attempts` có thể đã bằng số `attempts` cấu hình, `updated_at` đứng yên.
- UI/SSE: có thể thấy `started`/`failed` nhưng không có `dead_lettered`; người xem tưởng job "biến mất".

#### 3) Vì sao lab chấp nhận

- Handler in-memory là cách ngắn nhất để minh hoạ DLQ + redrive, không cần thêm bảng outbox hay reconciler.
- Cửa sổ chết giữa hai bước rất hẹp; test hiện tại tập trung vào luồng thường.

#### 4) Cách phát hiện trong production

- Metric: gauge `jobs_failed_without_dlq` (job trong failed set trừ job đã có trong `orders-dlq`), alert nếu `> 0` kéo dài 2 phút.
- Query order kẹt:
  ```sql
  SELECT run_id, order_id, status, attempts, updated_at
  FROM orders
  WHERE status NOT IN ('done', 'dead')
    AND updated_at < now() - interval '5 minutes';
  ```
- Script đối chiếu failed set với DLQ (chạy định kỳ hoặc làm job reconcile):
  ```js
  const failed = await ordersQueue.getJobs(['failed'], 0, -1, true);
  const dlqJobs = await dlq.getJobs(['waiting', 'failed', 'delayed'], 0, -1, true);
  const dlqIds = new Set(dlqJobs.map((j) => j.data.jobId ?? j.id));
  const missing = failed.filter((j) => !dlqIds.has(j.id));
  ```
- Alert `orders_stuck_total > 0` (đếm query trên) và dashboard độ sâu `orders-dlq` theo thời gian.

#### 5) Cách sửa dứt điểm & trade-off

- **(a) Reconciler định kỳ**: job/cron mỗi 30–60 giây quét failed set + order kẹt rồi gọi lại `deadLetterJob` (idempotent nhờ job id cố định). Trade-off: trễ tối đa một chu kỳ, cần khoá để không chạy trùng; nhưng chữa được mọi kiểu crash.
- **(b) Dead-letter ngay trong processor ở lần thử cuối**: processor tự kiểm tra `attemptsMade + 1 >= opts.attempts` rồi `dlq.add` + update DB trước khi throw. Trade-off: phải tự quản `attempts`, không cứu được kill/OOM, và dễ sai nếu BullMQ đổi ngữ nghĩa.
- **(c) Outbox trong DB**: trong cùng transaction ghi effect, ghi thêm dòng "cần dead-letter"; publisher riêng đọc outbox đẩy DLQ. Trade-off: thêm bảng + publisher, nhưng bền và đúng thứ tự — cách production thường chọn.

#### 6) Trả lời phỏng vấn (VI)

Dead-letter trong handler `failed` là side effect in-memory, nên worker chết đúng lúc job chuyển sang failed sẽ để job trong failed set mà không vào DLQ. Cách bền là outbox trong cùng transaction, hoặc reconciler quét failed set và order kẹt rồi dead-letter lại. Lab mình chấp nhận vì cửa sổ hẹp và muốn ví dụ gọn, nhưng production phải có reconcile kèm alert.

#### 7) Interview answer (EN)

Dead-lettering inside the `failed` handler is an in-memory side effect, so if the worker dies right when the job becomes failed, the job stays in the failed set and never reaches the DLQ. The durable fix is a transactional outbox, or a reconciler that scans the failed set and stuck orders and retries the dead-letter step. I kept it simple in this lab on purpose, but production needs reconciliation plus alerting.

### G2. Trace event qua Redis pub/sub không bền

#### 1) Tình huống cụ thể (minh hoạ)

- `t=0 ms`: order được enqueue; API publish `enqueued` lên channel `trace:<runId>`.
- `t=50 ms`: worker publish `started`, `effect_written`.
- `t=100 ms`: client SSE mất mạng/đóng tab, hoặc API restart đúng lúc này.
- `t=120 ms`: worker publish `completed` nhưng không còn subscriber → message bị bỏ.
- `t=5 s`: client kết nối lại và chỉ thấy event **sau** thời điểm đó; các bước trước bị thiếu.

#### 2) Hậu quả thấy được (DB / queue / UI)

- DB vẫn `done` + 1 effect, nhưng UI có thể đứng ở bước giữa hoặc thiếu `enqueued`/`started`.
- Không có cách replay event đã mất; log API cũng không phát lại được.
- Debug từ UI không đáng tin: "không thấy event" không đồng nghĩa "job chưa chạy".

#### 3) Vì sao lab chấp nhận

- Pub/sub đơn giản, độ trễ thấp, đủ cho demo ngắn và tương tác trực tiếp.
- Lab ưu tiên dạy luồng job/retry/DLQ; lưu event bền là bài toán của hạ tầng observability.

#### 4) Cách phát hiện trong production

- Gắn `seq` tăng dần cho mỗi `runId`; UI phát hiện lỗ hổng và gửi metric `sse_event_gap_total`; alert nếu `> 0`.
- So sánh counter phía worker `trace_publish_total{type}` với counter phía API `sse_sent_total{type}`; lệch kéo dài = mất event.
- Theo dõi tỉ lệ SSE reconnect; nếu reconnect tăng mà event thiếu, kiểm tra `Last-Event-ID` (khi đã có stream bền).

#### 5) Cách sửa dứt điểm & trade-off

- **Redis Streams**: `XADD` thay cho `PUBLISH`, đọc theo `last_id`, reconnect bằng `Last-Event-ID`, trim theo thời gian/số lượng. Trade-off: thêm logic đọc/trim và giới hạn bộ nhớ.
- **Bảng event trong Postgres**: lưu event kèm `(run_id, seq)`, API đọc lại khi reconnect. Trade-off: tăng ghi DB, cần TTL dọn.
- **Kafka/durable log**: bền và replay tốt nhưng quá nặng cho lab 1. Trade-off: vận hành phức tạp.

#### 6) Trả lời phỏng vấn (VI)

Redis pub/sub chỉ đẩy message tới subscriber đang online, nên client ngắt hoặc API restart là event đó mất, UI thiếu bước. Muốn bền thì dùng Redis Streams và reconnect bằng `Last-Event-ID`, hoặc lưu event vào DB rồi replay. Đổi lại phải lo trim/retention và thêm code đọc; với lab mình chấp nhận mất event vì demo ngắn.

#### 7) Interview answer (EN)

Redis pub/sub only delivers to subscribers that are online, so a dropped client or an API restart loses that event and the UI misses a step. To make it durable you use Redis Streams with `Last-Event-ID` on reconnect, or persist events in the database and replay them. The cost is retention/trimming and extra read logic; in this lab I accept event loss because the demo is short and interactive.

### G3. Idempotency chỉ đúng trong phạm vi DB của lab

#### 1) Tình huống cụ thể (minh hoạ)

- `t=0 ms`: worker ghi `order_effects` (OK) rồi gọi API thanh toán bên ngoài.
- `t=2 s`: lời gọi thanh toán timeout phía client, nhưng bên kia **đã** trừ tiền.
- `t=2.1 s`: worker throw → BullMQ retry.
- `t=2.6 s`: lần thử lại gọi thanh toán lần hai **không** kèm idempotency key → trừ tiền lần nữa.
- DB vẫn chỉ có 1 dòng `order_effects`, nên invariant của lab vẫn "đúng" trong khi thực tế đã lặp.

#### 2) Hậu quả thấy được (DB / queue / UI)

- Side effect bên ngoài bị lặp (trừ tiền, gửi email, tạo đơn ở hệ thống khác).
- DB lab đúng 1 effect → UI báo `completed` một lần, che mất lỗi thật.
- Log có hai lần gọi ra ngoài nhưng không có dấu vết trong bảng lab.

#### 3) Vì sao lab chấp nhận

- Side effect của lab là insert DB, không gọi dịch vụ thật (an toàn cho demo public).
- `UNIQUE(run_id, order_id)` + `ON CONFLICT` đủ để dạy idempotency phía DB.

#### 4) Cách phát hiện trong production

- Bảng/outbox có `external_id` (idempotency key); query trùng:
  ```sql
  SELECT external_id, COUNT(*) AS n
  FROM external_effects
  GROUP BY external_id
  HAVING COUNT(*) > 1;
  ```
- Metric `external_duplicate_total`; alert khi `> 0`.
- Theo dõi tỉ lệ `idempotency_key_conflict` / lỗi 409 từ nhà cung cấp thanh toán.

#### 5) Cách sửa dứt điểm & trade-off

- **Idempotency key gửi sang bên kia** (vd `run_id:order_id` hoặc job id), nhà cung cấp tự dedupe trong cửa sổ thời gian của họ. Trade-off: phụ thuộc provider có hỗ trợ và thời gian giữ key.
- **Outbox + at-least-once**: ghi outbox cùng transaction DB, publisher gửi lặp được, bên nhận dedupe. Trade-off: thêm bảng, publisher, và vẫn cần dedupe phía nhận.
- **Exactly-once tuyệt đối** gần như không có khi qua mạng; đừng hứa. Trade-off: phức tạp và vẫn dựa vào idempotency hai phía.

#### 6) Trả lời phỏng vấn (VI)

`ON CONFLICT` chỉ bảo vệ dữ liệu trong DB của mình, không bảo vệ lời gọi ra ngoài như thanh toán hay email. Muốn an toàn phải gửi idempotency key để bên nhận dedupe, hoặc dùng outbox rồi gửi lặp được. Lab chỉ mô phỏng side effect bằng insert DB nên chưa chứng minh được phần ngoài; production phải thiết kế idempotency ở cả hai phía.

#### 7) Interview answer (EN)

`ON CONFLICT` only protects data inside my own database; it does nothing for outbound calls like payments or email. The safe pattern is to send an idempotency key so the receiver can dedupe, or use an outbox and allow at-least-once delivery. This lab models the side effect as a DB insert, so it does not prove the external part; production has to design idempotency on both sides.

### G4. `lockDuration` 5 giây quá ngắn cho job thật

#### 1) Tình huống cụ thể (minh hoạ)

- `t=0 s`: worker nhận job, `lockDuration=5 s`.
- `t=4 s`: job gọi dịch vụ chậm; event loop bận nên nhịp gia hạn lock không chạy kịp.
- `t=5 s`: lock hết hạn (theo cấu hình lab).
- `t=7 s`: BullMQ đánh dấu job **stalled** và đưa về hàng đợi; worker thứ hai nhận cùng job trong khi worker đầu vẫn đang chạy.
- Hai worker cùng xử lý → side effect ngoài có thể bị gọi hai lần.

#### 2) Hậu quả thấy được (DB / queue / UI)

- Log có hai `started` cho cùng job; metric `stalled` tăng.
- DB lab vẫn 1 effect nhờ `ON CONFLICT`, nhưng side effect ngoài (nếu có) bị lặp.
- UI có thể thấy job "chạy lại từ đầu" dù trước đó đã gần xong.

#### 3) Vì sao lab chấp nhận

- `lockDuration=5 s` giúp test crash-after-write chạy nhanh (không phải chờ lâu).
- Lab dùng processor ngắn + idempotent DB nên rủi ro chạy song song không lộ ra ngoài.

#### 4) Cách phát hiện trong production

- Metric `bull_stalled_total{queue="orders"}`; alert khi `> 0` với job được kỳ vọng chạy lâu.
- Histogram `job_duration_seconds`; alert khi p99 gần `lockDuration` (vd vượt 80%).
- Log cảnh báo khi thời gian xử lý vượt nửa `lockDuration`; theo dõi `maxStalledCount`.

#### 5) Cách sửa dứt điểm & trade-off

- **Đặt `lockDuration` lớn hơn p99 thời gian job** và giữ event loop rảnh (không CPU-block); BullMQ có cơ chế gia hạn lock định kỳ, nhưng không cứu được process bị treo.
- **Tách job dài/CPU-bound sang sandboxed processor** để event loop vẫn gia hạn lock. Trade-off: thêm process, phức tạp debug.
- **Chia job lớn thành nhiều job nhỏ / checkpoint**. Trade-off: nhiều job hơn, cần thiết kế resume.
- Đánh đổi chung: lock dài → phục hồi sau crash chậm; lock ngắn → dễ stalled giả.

#### 6) Trả lời phỏng vấn (VI)

BullMQ giữ lock và gia hạn định kỳ, nhưng nếu job chạy lâu hơn `lockDuration` mà nhịp gia hạn không chạy kịp thì job bị coi là stalled và có thể chạy song song. Cách sửa là đặt lock dài hơn p99, tránh block event loop, hoặc đẩy việc nặng sang sandboxed worker. Lab để 5 giây cho nhanh test crash, đổi lại phải chấp nhận rủi ro stalled.

#### 7) Interview answer (EN)

BullMQ holds a lock and renews it periodically, but if a job runs longer than `lockDuration` and the renewal cannot keep up, the job is considered stalled and may run in parallel. The fix is to set the lock above your p99, avoid blocking the event loop, or move heavy work to a sandboxed worker. This lab uses five seconds to make crash tests fast, and accepts the stalled risk as a trade-off.

### G5. ElasticMQ/SQS chưa làm — không suy ra AWS SQS từ lab BullMQ

#### 1) Tình huống cụ thể (minh hoạ)

- Người đọc thấy DLQ/retry trong lab rồi giả định SQS cũng có "lock" và tự redrive giống BullMQ.
- Hoặc bỏ qua `DeleteMessage` khi làm SQS thật vì nghĩ "xử lý xong là tự mất".
- `t=0 s`: nhận message; `t=30 s`: visibility timeout hết hạn do không `DeleteMessage`.
- Message xuất hiện lại, `ApproximateReceiveCount` tăng, và có thể vào DLQ theo redrive policy — khác hẳn mô hình lab.

#### 2) Hậu quả thấy được (DB / queue / UI)

- Thiết kế SQS sai: message bị xử lý lặp, retry không kiểm soát, DLQ đầy.
- Không có khái niệm `stalled` như BullMQ; UI/lab không mô phỏng được hành vi này.
- Tài liệu sai thuật ngữ khiến người học trả lời phỏng vấn lẫn giữa hai mô hình.

#### 3) Vì sao lab chấp nhận

- Adapter ElasticMQ nằm ngoài phạm vi Phase 5 (theo ROADMAP: làm sau khi public).
- Lab 1 ưu tiên BullMQ; ghi rõ khác biệt quan trọng hơn là làm nửa vời cả hai.

#### 4) Cách phát hiện trong production

- Với hệ thống SQS thật: CloudWatch `ApproximateNumberOfMessagesVisible`, `ApproximateAgeOfOldestMessage`, `ApproximateReceiveCount`, và độ sâu DLQ; alarm khi DLQ `> 0`.
- Với repo này: thêm bước CI grep chặn thuật ngữ SQS dùng sai trong tài liệu BullMQ; review checklist bắt buộc nêu rõ "lab BullMQ" khi so sánh.

#### 5) Cách sửa dứt điểm & trade-off

- **Viết adapter ElasticMQ/SQS riêng** với sơ đồ trạng thái, test `DeleteMessage`, visibility timeout, redrive policy. Trade-off: ElasticMQ không tương thích 100% AWS, vẫn cần test trên SQS thật.
- **Dùng SQS thật trong integration test** (hoặc LocalStack) để xác nhận hành vi. Trade-off: cần tài khoản/chi phí, chậm hơn.
- **Giữ tài liệu tách bạch** hai mô hình và không so sánh 1-1. Trade-off: người đọc phải tự nối hai lab.

#### 6) Trả lời phỏng vấn (VI)

BullMQ dùng lock/stalled và không có DLQ sẵn, còn SQS dùng visibility timeout, phải `DeleteMessage`, và redrive policy mới đẩy sang DLQ. Vì vậy không thể suy hành vi SQS từ lab BullMQ, dù khái niệm retry/DLQ nhìn giống nhau. Muốn kết luận về SQS thì phải làm adapter ElasticMQ/SQS và test trên môi trường tương thích hoặc SQS thật.

#### 7) Interview answer (EN)

BullMQ uses locks and stalled jobs and has no built-in DLQ, while SQS uses visibility timeouts, requires `DeleteMessage`, and relies on a redrive policy to reach a DLQ. So you cannot infer SQS behavior from a BullMQ lab even though retry and DLQ look similar. To make claims about SQS you need a separate ElasticMQ/SQS adapter and tests against a compatible environment or real SQS.
