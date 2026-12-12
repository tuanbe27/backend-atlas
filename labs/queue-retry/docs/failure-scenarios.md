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
- **Quan sát**: redrive enqueue job mới, đưa `orders` về `queued`/`attempts=0` và xoá job khỏi DLQ; job mới chạy xong → `done` + 1 effect; redrive lần 2 không enqueue lại.
- **Invariant**: không side effect lặp khi redrive.
- **Test**: `src/order-flow.integration.test.ts` → "dead-letters a permanent failure and redrives safely" và "redriving twice processes the order once, empties the DLQ and keeps one effect".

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
- Sau đó: job nằm trong failed set nhưng **không** có bản sao trong `orders-dlq`; không có cơ chế nào tự chạy lại handler.
- `t=1 phút`: `orders.status` vẫn là `queued` (worker chỉ ghi `done` hoặc `dead`), không phải `dead`.
- Biến thể không cần crash: `dlq.add` hoặc `UPDATE orders` lỗi (Redis/Postgres chập chờn) → `deadLetterJob` throw, handler chỉ log `dead-letter failed` rồi bỏ qua.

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
- Script đối chiếu failed set với DLQ (chạy định kỳ hoặc làm job reconcile). Job DLQ có id `dlqJobId(originalId)` = `dlq:<id>:dead` và `data` không chứa id gốc, nên phải tra theo id đó:
  ```js
  const failed = await ordersQueue.getJobs(['failed'], 0, -1, true);
  const missing = [];
  for (const j of failed) {
    if (j.attemptsMade < (j.opts.attempts ?? 1)) continue; // chưa hết lượt thử
    if (!(await dlq.getJob(dlqJobId(j.id)))) missing.push(j);
  }
  ```
  Lưu ý: `removeOnFail: { count: 100 }` chỉ giữ 100 job failed gần nhất, nên script này bỏ sót khi lỗi nhiều; query DB ở trên mới là nguồn chính.
- Alert `orders_stuck_total > 0` (đếm query trên) và dashboard độ sâu `orders-dlq` theo thời gian.

#### 5) Cách sửa dứt điểm & trade-off

- **(a) Reconciler định kỳ**: job/cron mỗi 30–60 giây quét order kẹt (DB) + failed set rồi gọi lại `deadLetterJob` (idempotent nhờ job id cố định). Trade-off: trễ tối đa một chu kỳ, cần khoá để không chạy trùng, phải phân biệt order kẹt vì đang retry/backoff với order đã hết lượt; nhưng chữa được mọi kiểu crash.
- **(b) Dead-letter ngay trong processor ở lần thử cuối**: processor tự kiểm tra `attemptsMade + 1 >= opts.attempts` rồi `dlq.add` + update DB trước khi throw. Trade-off: phải tự quản `attempts`, không cứu được kill/OOM, và dễ sai nếu BullMQ đổi ngữ nghĩa.
- **(c) Outbox trong DB, kết hợp (b)**: ở lần thử cuối, processor mở transaction riêng ghi `status = 'dead'` + một dòng outbox "cần dead-letter"; publisher riêng đọc outbox đẩy sang DLQ. Không thể ghi chung transaction với effect, vì job fail nghĩa là transaction effect đã rollback. Trade-off: thêm bảng + publisher; vẫn còn cửa sổ crash trước khi transaction này commit, nên vẫn cần (a) làm lưới an toàn.

#### 6) Trả lời phỏng vấn (VI)

Dead-letter trong handler `failed` là callback best-effort chạy trong tiến trình worker, nên worker chết (hoặc Redis/Postgres lỗi) đúng lúc job chuyển sang failed sẽ để job trong failed set mà không vào DLQ, order vẫn `queued`. Cách bền là reconciler định kỳ quét order kẹt rồi dead-letter lại — an toàn vì job id DLQ cố định; có thể thêm outbox ở lần thử cuối để thu hẹp cửa sổ. Lab mình chấp nhận để ví dụ gọn, nhưng production phải có reconcile kèm alert.

#### 7) Interview answer (EN)

Dead-lettering in the `failed` event handler is a best-effort, in-process callback. If the worker dies, or Redis or Postgres errors, after BullMQ marks the job as failed but before the handler finishes, the job sits in the failed set, never reaches the DLQ, and the order stays `queued`. The durable fix is a periodic reconciler that finds stuck orders and re-runs the dead-letter step, which is safe because the DLQ job ID is deterministic. An outbox written on the final attempt can narrow the window, but it doesn't replace the reconciler. I kept the handler simple in this lab on purpose; in production I'd add the reconciler plus an alert on stuck orders.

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
- Trạng thái thật vẫn đọc được từ DB qua `GET /runs/:id` (snapshot `orders`); chỉ dòng thời gian event là mất.
- Debug từ UI không đáng tin: "không thấy event" không đồng nghĩa "job chưa chạy".

#### 3) Vì sao lab chấp nhận

- Pub/sub đơn giản, độ trễ thấp, đủ cho demo ngắn và tương tác trực tiếp.
- Lab ưu tiên dạy luồng job/retry/DLQ; lưu event bền là bài toán của hạ tầng observability.

#### 4) Cách phát hiện trong production

- Gắn `seq` tăng dần cho mỗi `runId`; UI phát hiện lỗ hổng và gửi metric `sse_event_gap_total`; alert nếu `> 0`.
- So sánh counter phía worker `trace_publish_total{type}` với counter phía API `sse_sent_total{type}`; lệch kéo dài = mất event.
- Theo dõi tỉ lệ SSE reconnect; nếu reconnect tăng mà event thiếu, kiểm tra `Last-Event-ID` (khi đã có stream bền).

#### 5) Cách sửa dứt điểm & trade-off

- **Giảm nhẹ rẻ nhất**: khi SSE reconnect, UI gọi lại snapshot từ DB để đồng bộ trạng thái (không khôi phục timeline). Trade-off: vẫn mất chi tiết từng bước.
- **Redis Streams**: `XADD` thay cho `PUBLISH`, đọc theo `last_id`, reconnect bằng `Last-Event-ID`, trim theo thời gian/số lượng. Trade-off: thêm logic đọc/trim và giới hạn bộ nhớ.
- **Bảng event trong Postgres**: lưu event kèm `(run_id, seq)`, API đọc lại khi reconnect. Trade-off: tăng ghi DB, cần TTL dọn.
- **Kafka/durable log**: bền và replay tốt nhưng quá nặng cho lab 1. Trade-off: vận hành phức tạp.

#### 6) Trả lời phỏng vấn (VI)

Redis pub/sub chỉ đẩy message tới subscriber đang kết nối, nên client ngắt hoặc API restart là event đó mất, UI thiếu bước — dù DB vẫn đúng. Muốn bền thì dùng Redis Streams và reconnect bằng `Last-Event-ID`, hoặc lưu event vào DB rồi replay. Đổi lại phải lo trim/retention và thêm code đọc; với lab mình chấp nhận mất event vì demo ngắn, và DB vẫn là nguồn sự thật.

#### 7) Interview answer (EN)

Redis pub/sub only delivers to subscribers that are connected at that moment, so a dropped client or an API restart loses the event and the UI misses a step, even though the database is still correct. To make it durable, you'd use Redis Streams and resume from `Last-Event-ID` on reconnect, or persist events in the database and replay them. The cost is retention, trimming, and extra read logic. In this lab I accept losing events because the demo is short and interactive, and the database remains the source of truth.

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

- Bảng/outbox có `external_id` (idempotency key); query trùng phía mình (chỉ có ý nghĩa nếu cột này không có `UNIQUE`):
  ```sql
  SELECT external_id, COUNT(*) AS n
  FROM external_effects
  GROUP BY external_id
  HAVING COUNT(*) > 1;
  ```
- Lặp do provider thì DB mình không thấy: phải đối soát với báo cáo của provider (vd số giao dịch theo `order_id` trong statement/webhook), rồi đẩy kết quả thành metric `external_duplicate_total`; alert khi `> 0`.
- Theo dõi tỉ lệ `idempotency_key_conflict` / lỗi 409 từ nhà cung cấp thanh toán.

#### 5) Cách sửa dứt điểm & trade-off

- **Idempotency key gửi sang bên kia** (vd `run_id:order_id` hoặc job id), nhà cung cấp tự dedupe trong cửa sổ thời gian của họ. Trade-off: phụ thuộc provider có hỗ trợ và thời gian giữ key.
- **Outbox + at-least-once**: ghi outbox cùng transaction DB, publisher gửi lặp được, bên nhận dedupe. Trade-off: thêm bảng, publisher, và vẫn cần dedupe phía nhận.
- **Exactly-once tuyệt đối** gần như không có khi qua mạng; đừng hứa. Trade-off: phức tạp và vẫn dựa vào idempotency hai phía.

#### 6) Trả lời phỏng vấn (VI)

`ON CONFLICT` chỉ bảo vệ dữ liệu trong DB của mình, không bảo vệ lời gọi ra ngoài như thanh toán hay email. Muốn an toàn phải gửi idempotency key để bên nhận dedupe, hoặc dùng outbox rồi gửi lặp được. Lab chỉ mô phỏng side effect bằng insert DB nên chưa chứng minh được phần ngoài; production phải thiết kế idempotency ở cả hai phía.

#### 7) Interview answer (EN)

`ON CONFLICT` only protects data inside my own database; it does nothing for outbound calls like payments or emails. The safe pattern is to send an idempotency key so the receiver can dedupe, or to use an outbox with at-least-once delivery and dedupe on the receiving side. This lab models the side effect as a database insert, so it says nothing about external side effects; in production, idempotency has to be designed on both sides.

### G4. `lockDuration` 5 giây quá ngắn khi event loop bị chặn

#### 1) Tình huống cụ thể (minh hoạ)

- Lưu ý: BullMQ tự gia hạn lock khoảng mỗi `lockDuration / 2` (2,5 s) trong lúc job chạy, nên job **chờ I/O** lâu (gọi dịch vụ chậm) **không** tự gây stalled. Rủi ro là event loop bị chặn hoặc không tới được Redis.
- `t=0 s`: worker nhận job, `lockDuration=5 s`, `stalledInterval=2 s`.
- `t=1 s`: job chạy đoạn CPU nặng/đồng bộ (parse file lớn, hash, GC dài) → event loop bị chặn, nhịp gia hạn ở `t=2,5 s` không chạy.
- `t=5 s`: lock hết hạn.
- `t≈6 s`: stalled checker (chạy mỗi 2 s, ở worker khác hoặc chính worker này) thấy job mất lock → đánh dấu **stalled** và đưa về `wait`; worker thứ hai nhận cùng job trong khi worker đầu vẫn chạy.
- Hai worker cùng xử lý → side effect ngoài có thể bị gọi hai lần; worker đầu chạy xong sẽ lỗi khi move job (mất lock). Với `maxStalledCount` mặc định là 1, lần stalled thứ hai làm job fail luôn.

#### 2) Hậu quả thấy được (DB / queue / UI)

- Log có hai `started` cho cùng job; metric `stalled` tăng.
- DB lab vẫn 1 effect nhờ `ON CONFLICT`, nhưng side effect ngoài (nếu có) bị lặp.
- UI có thể thấy job "chạy lại từ đầu" dù trước đó đã gần xong.

#### 3) Vì sao lab chấp nhận

- `lockDuration=5 s` giúp test crash-after-write chạy nhanh (không phải chờ lâu).
- Lab dùng processor ngắn + idempotent DB nên rủi ro chạy song song không lộ ra ngoài.

#### 4) Cách phát hiện trong production

- Metric `bull_stalled_total{queue="orders"}`; alert khi `> 0` với job được kỳ vọng chạy lâu.
- Đo event loop lag (`perf_hooks.monitorEventLoopDelay`) trên worker; alert khi max lag vượt `lockDuration / 2`. Đây là tín hiệu đúng, không phải thời gian chạy job.
- Theo dõi lỗi Redis/độ trễ lệnh từ worker, và log `Missing lock for job` khi worker đầu move job thất bại.

#### 5) Cách sửa dứt điểm & trade-off

- **Đặt `lockDuration` lớn hơn khoảng chặn event loop / mất kết nối Redis dài nhất chấp nhận được** (không phải thời gian job, vì lock được gia hạn). Trade-off: lock dài → worker chết thật thì job lâu được nhận lại.
- **Tách job dài/CPU-bound sang sandboxed processor** để event loop vẫn gia hạn lock. Trade-off: thêm process, phức tạp debug.
- **Chia job lớn thành nhiều job nhỏ / checkpoint**. Trade-off: nhiều job hơn, cần thiết kế resume.
- **Side effect idempotent** (xem G3) để chạy trùng không gây hại. Đây là phòng tuyến cuối, vì stalled không thể loại bỏ hoàn toàn.
- Đánh đổi chung: lock dài → phục hồi sau crash chậm; lock ngắn → dễ stalled giả.

#### 6) Trả lời phỏng vấn (VI)

BullMQ giữ lock và tự gia hạn trong lúc job chạy, nên job chờ I/O lâu không sao. Rủi ro là event loop bị chặn hoặc mất Redis lâu hơn `lockDuration`: lần gia hạn bị lỡ, job bị coi là stalled và worker khác có thể chạy song song. Cách sửa là chọn `lockDuration` theo khoảng chặn tệ nhất chứ không theo thời gian job, đẩy việc CPU sang sandboxed processor, theo dõi event loop lag, và giữ side effect idempotent. Lab để 5 giây cho nhanh test crash, đổi lại chấp nhận rủi ro stalled cao hơn.

#### 7) Interview answer (EN)

BullMQ holds a lock on each active job and renews it automatically, so a job that's just waiting on slow I/O is fine. The risk is when the event loop is blocked, or Redis is unreachable, for longer than `lockDuration`: a renewal is missed, the job is marked as stalled, and another worker can pick it up while the first one is still running. The fix is to size `lockDuration` for the worst stall you expect rather than for job duration, move CPU-heavy work to a sandboxed processor, monitor event loop lag, and keep side effects idempotent. This lab uses five seconds so the crash tests run fast, and accepts a higher stall risk in exchange.

### G5. ElasticMQ là môi trường tương thích cho lab, không chứng minh toàn bộ hành vi AWS SQS

#### 1) Tình huống cụ thể (minh hoạ)

- Lab 1 đã có adapter SQS qua ElasticMQ (`QUEUE_DRIVER=sqs`, profile `queue-sqs`) với `VisibilityTimeout`, `DeleteMessage`, `ApproximateReceiveCount`, và `RedrivePolicy` → `orders-dlq`.
- Tuy nhiên, nếu thấy ElasticMQ chạy ổn rồi suy ra 100% hành vi AWS SQS ngoài production (throughput, phân phối FIFO, giới hạn in-flight, IAM, CloudWatch, độ trễ mạng thật) thì vẫn sai.
- Ngoài ra, vẫn tuyệt đối không trộn thuật ngữ hai mô hình: BullMQ dùng **lock/stalled**, còn SQS dùng **visibility timeout** + `DeleteMessage`.

#### 2) Hậu quả thấy được (DB / queue / UI)

- Dùng ElasticMQ để chứng minh scale/latency hay hành vi edge-case của AWS SQS thật sẽ cho kết luận lệch.
- Nếu quên `DeleteMessage` (mô phỏng qua `failMode: "skip-delete"`), hết `VisibilityTimeout` message quay lại với `ApproximateReceiveCount` tăng, và sẽ vào DLQ khi vượt `maxReceiveCount`.

#### 3) Vì sao lab chấp nhận

- ElasticMQ chạy local/CI miễn phí không cần tài khoản AWS, đủ để chạy thật và kiểm chứng mô hình **visibility timeout + `DeleteMessage` + `RedrivePolicy` + idempotent consumer**.
- Các giới hạn phần cứng/managed service của AWS SQS được ghi rõ để người đọc không ngoại suy quá mức.

#### 4) Cách phát hiện trong production

- Với hệ thống SQS thật: metric CloudWatch `ApproximateNumberOfMessagesVisible`, `ApproximateNumberOfMessagesNotVisible`, `ApproximateAgeOfOldestMessage`, và `ApproximateNumberOfMessagesVisible` của queue DLQ; alarm khi DLQ `> 0`. `ApproximateReceiveCount` là **thuộc tính của từng message** (đọc khi `ReceiveMessage`), không phải metric CloudWatch — log nó để thấy message bị nhận lại.
- Với repo này: tài liệu và sơ đồ trạng thái của BullMQ và SQS tách riêng; không gọi lock/stalled là "visibility timeout".

#### 5) Cách sửa dứt điểm & trade-off

- **Tách riêng adapter ElasticMQ/SQS** (`src/sqs/`) với sơ đồ trạng thái và integration test cho `DeleteMessage` (`skip-delete`), `VisibilityTimeout`, và `RedrivePolicy`. Trade-off: giữ thêm adapter và profile compose.
- **Test bổ sung trên AWS SQS thật** khi cần xác nhận giới hạn throughput, IAM, hoặc FIFO exact behavior (giữ trong free tier). Trade-off: cần tài khoản AWS, chậm hơn.
- **Giữ tài liệu tách bạch** hai mô hình BullMQ và SQS.

#### 6) Trả lời phỏng vấn (VI)

BullMQ dùng lock/stalled và không có DLQ sẵn (lab tự viết), còn SQS dùng visibility timeout, consumer phải gọi `DeleteMessage`, và redrive policy tự đẩy message sang DLQ sau `maxReceiveCount` lần nhận. Trong lab 1, tôi tách riêng hai adapter: BullMQ chạy mặc định, còn SQS chạy qua ElasticMQ (`QUEUE_DRIVER=sqs`) với bài test quên `DeleteMessage` (`skip-delete`) và redrive policy. Tuy nhiên ElasticMQ chỉ là môi trường tương thích cho lab, không chứng minh toàn bộ hành vi AWS SQS ở production như throughput, FIFO hay CloudWatch.

#### 7) Interview answer (EN)

BullMQ relies on job locks and stall detection with a custom DLQ, whereas SQS uses a visibility timeout, requires explicit `DeleteMessage`, and relies on a redrive policy to move messages to the DLQ after `maxReceiveCount` receives. In this lab I keep both adapters separate—BullMQ by default and an ElasticMQ/SQS adapter (`QUEUE_DRIVER=sqs`) with integration tests for skipped `DeleteMessage`, visibility timeout redelivery, and DLQ redrive. Still, ElasticMQ is only a lab-compatible emulator and doesn't prove full AWS SQS production behavior such as throughput limits, FIFO semantics, or CloudWatch metrics.
