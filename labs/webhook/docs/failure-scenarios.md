# Failure Scenarios — Shopify Webhook Pipeline

Mỗi kịch bản gồm: cách gây, điều quan sát, invariant, test chứng minh.

## T1. HMAC trên raw body (ký gì verify nấy)

- **Cách gây**: gửi body có Unicode/khỏang trắng thừa, ký đúng trên chuỗi raw; sau đó gửi lại cùng JSON nhưng đã bỏ khoảng trắng mà giữ chữ ký cũ. Gửi thêm 3 biến thể: thiếu header, chữ ký sai, base64 sai độ dài (`"abc"`).
- **Quan sát**: request ký đúng → `200` và order được ghi; biến thể bị sửa/thiếu/sai → `401`, **không** có dòng nào trong `webhook_inbox`; `metrics.rejected_hmac` khớp số lần bị từ chối.
- **Invariant**: chữ ký chỉ đúng khi verify trên đúng byte Shopify đã ký; so sánh bằng `crypto.timingSafeEqual` sau khi so độ dài.
- **Test**: `src/webhook-pipeline.integration.test.ts` → T1.

## T2. Xoay vòng secret

- **Cách gây**: cấu hình `WEBHOOK_SECRET_CURRENT` + `WEBHOOK_SECRET_PREVIOUS`, gửi 3 request ký bằng current / previous / secret lạ.
- **Quan sát**: current và previous → `200`; secret lạ → `401`.
- **Invariant**: luôn thử `CURRENT` trước, chỉ thử `PREVIOUS` khi `CURRENT` không khớp; secret rỗng coi như không cấu hình.
- **Test**: `src/webhook-pipeline.integration.test.ts` → T2.

## T3. Race condition cùng `X-Shopify-Webhook-Id`

- **Cách gây**: `Promise.all` bắn 10 request hợp lệ cùng `webhook_id`.
- **Quan sát**: cả 10 trả `200`; `webhook_inbox` đúng 1 dòng; `support_effects` đúng 1 dòng; `metrics.duplicate_delivery = 9`, `metrics.processed = 1`.
- **Invariant**: tối đa 1 dòng `webhook_inbox` và 1 side effect cho mỗi `(run_id, webhook_id)`.
- **Test**: `src/webhook-pipeline.integration.test.ts` → T3.

## T4. Semantic diff trên `orders/updated`

- **Cách gây**: `wh-1` (10:00, `fulfillment_status: null`) → `wh-2` (10:01, chỉ thêm `browser_ip`, 6 trường CS giữ nguyên) → `wh-3` (10:02, `fulfillment_status: "fulfilled"`).
- **Quan sát**: `wh-1` processed + 1 effect; `wh-2` `skipped_no_change`, `effectsCount` vẫn 1, `source_updated_at` đã lên 10:01; `wh-3` processed + effect thứ hai.
- **Invariant**: hash SHA-256 trên JSON chuẩn hoá của **đúng 6 trường** quyết định "có thay đổi"; nhiễu ngoài phạm vi không được tạo side effect.
- **Test**: `src/webhook-pipeline.integration.test.ts` → T4.

## T5. Sự kiện đến sai thứ tự (`updated_at` cũ)

- **Cách gây**: xử lý `wh-new` (10:05, `fulfilled`) trước, rồi gửi `wh-old` (10:01, `unfulfilled`).
- **Quan sát**: `wh-old` → `skipped_stale`; order vẫn `fulfilled`, `source_updated_at` vẫn 10:05; `effectsCount` không tăng.
- **Invariant**: không bao giờ ghi đè bằng phiên bản cũ hơn `source_updated_at` đã lưu.
- **Test**: `src/webhook-pipeline.integration.test.ts` → T5.

## T6. Durable inbox, sweeper và DB lỗi

- **Cách gây**: (a) gửi webhook với `X-Lab-Fail-Mode: enqueue-error`; (b) chạy API với pool đã `end()` để mô phỏng Postgres không dùng được.
- **Quan sát**: (a) trả `200` với `enqueued:false`, dòng inbox vẫn `enqueue_status='pending'`; `POST /runs/:runId/sweeper/tick` trả `{replayed:1}`, worker xử lý xong, `metrics.replayed_from_inbox = 1`, `metrics.processed = 1`. (b) HTTP trả `>= 500`, **không bao giờ** `200`.
- **Invariant**: chỉ trả `200` sau khi webhook đã nằm bền vững trong `webhook_inbox`.
- **Test**: `src/webhook-pipeline.integration.test.ts` → T6.

## T7. Retry tạm thời, idempotent side effect, poison message → DLQ → replay

- **Cách gây**: `transient-1` (fail lần 1) và `permanent` (fail tới hết `RETRY_ATTEMPTS`).
- **Quan sát**: `transient-1` → `metrics.retried >= 1`, lần 2 pass, `effectsCount = 1`. `permanent` → `metrics.dlq = 1`, `process_status='dlq'`, chưa có effect; gọi replay → `processed`, `effectsCount = 1`.
- **Invariant**: retry/replay không nhân đôi side effect; DLQ chỉ nhận job đã hết lượt thử.
- **Test**: `src/webhook-pipeline.integration.test.ts` → T7.

---

## Giới hạn đã biết

Phần này ghi rõ những chỗ lab **cố ý** làm đơn giản hoặc chưa làm, để người đọc không suy ra sai sang production. Mọi mốc thời gian dưới đây là **minh hoạ**, không phải số đo production.

### G1. Hai thay đổi khác nhau rơi cùng một mốc `updated_at`

#### 1) Tình huống cụ thể (minh hoạ)

- `t=0`: Shopify ghi `fulfillment_status='fulfilled'`, `updated_at=10:00:00`; webhook A được gửi.
- `t=1 s`: một thay đổi khác (cùng `fulfillment_status`) cũng ghi `updated_at=10:00:00`; webhook B được gửi.
- Lab so sánh `incoming.updated_at < stored.source_updated_at` và hash projection. Nếu A được xử lý trước, B có `updated_at` **bằng** mốc đã lưu nên **không** bị coi là stale; B chỉ bị bỏ nếu hash trùng.

#### 2) Hậu quả thấy được

- Nếu hai thay đổi tạo ra cùng một projection (hoặc khác nhau đúng một trường), thứ tự xử lý quyết định giá trị cuối — dù Shopify coi chúng là hai phiên bản khác nhau.
- `source_updated_at` không còn phân biệt được "ai mới hơn"; `skipped_stale` không bắt được trường hợp này.

#### 3) Vì sao lab chấp nhận

- `updated_at` độ phân giải giây là dữ liệu duy nhất Shopify gửi kèm trong lab; thêm cột `sequence`/`version` sẽ phải giả định API mà payload không có.
- Đây là giới hạn của **dữ liệu nguồn**, không phải của code; test T5 chỉ mô phỏng lệch thời gian rõ ràng.

#### 4) Cách phát hiện trong production

- So sánh `customer_support_orders.updated_at` (thời điểm ghi của mình) với `source_updated_at`: nếu nhiều bản ghi có `updated_at` trùng mốc nhưng nội dung khác nhau trong cùng một cửa sổ, đếm metric `webhook_same_timestamp_conflict_total`.
- Đối soát định kỳ với Shopify GraphQL (`updated_at_min`) và đếm số đơn lệch.

#### 5) Cách sửa dứt điểm & trade-off

- **Dùng kèm `X-Shopify-Event-Id`/webhook id** làm thứ tự phụ khi `updated_at` bằng nhau (so sánh lexicographic) — chỉ là heuristic, không đảm bảo thứ tự thật.
- **Đọc lại nguồn sự thật** (GraphQL `order.updatedAt` + `fulfillment_status`) trong worker trước khi ghi — chậm hơn, tốn rate limit, nhưng loại bỏ mơ hồ.
- **Reconciliation job** (xem G4) là lưới an toàn cuối cùng.

#### 6) Trả lời phỏng vấn (VI)

`updated_at` của Shopify có độ phân giải giây, nên hai thay đổi khác nhau có thể cùng mốc. Guard `updated_at` của mình chỉ chặn được sự kiện **cũ hơn**, không phân xử được hai sự kiện bằng nhau; khi đó hash projection quyết định có ghi hay không, còn giá trị cuối phụ thuộc thứ tự xử lý. Production phải coi đây là giới hạn của nguồn dữ liệu: dùng thêm id sự kiện làm thứ tự phụ, hoặc đọc lại GraphQL, và luôn có job đối soát.

#### 7) Interview answer (EN)

Shopify's `updated_at` has one-second resolution, so two distinct changes can share a timestamp. My ordering guard only rejects events that are strictly older; it cannot order two events with the same timestamp, and in that case the projection hash decides whether I write, while the final value depends on processing order. In production I'd treat this as a source-data limitation: use the event id as a tiebreaker, or re-read the order from GraphQL before writing, and always keep a reconciliation job as the backstop.

### G2. Side effect ngoài ranh giới Postgres

#### 1) Tình huống cụ thể (minh hoạ)

- `t=0`: worker ghi `support_effects` (OK), rồi gọi dịch vụ ngoài (email, trừ tiền, tạo ticket).
- `t=2 s`: lời gọi timeout phía client nhưng bên kia **đã** thực hiện.
- `t=2.1 s`: worker throw → BullMQ retry.
- `t=2.6 s`: lần thử lại gọi dịch vụ ngoài lần hai, không kèm idempotency key → lặp side effect.

#### 2) Hậu quả thấy được

- DB lab vẫn đúng 1 dòng `support_effects` → UI báo "processed" một lần, che mất việc email đã gửi hai lần.
- Không có dấu vết nào trong bảng lab về lần gọi thứ hai.

#### 3) Vì sao lab chấp nhận

- Side effect của lab là insert DB, an toàn cho demo public.
- `UNIQUE (run_id, webhook_id)` + `ON CONFLICT DO NOTHING` chỉ bảo vệ dữ liệu trong Postgres.

#### 4) Cách phát hiện trong production

- Ghi `external_id` (idempotency key = `run_id:webhook_id`) vào bảng outbox; đối soát với báo cáo provider (số email/giao dịch theo `order_id`).
- Metric `external_duplicate_total`, alert khi `> 0`; theo dõi lỗi 409/idempotency-conflict từ provider.

#### 5) Cách sửa dứt điểm & trade-off

- **Idempotency key** gửi sang provider, để họ dedupe trong cửa sổ thời gian của họ. Trade-off: phụ thuộc provider có hỗ trợ và giữ key bao lâu.
- **Outbox + at-least-once**: ghi outbox cùng transaction DB, publisher gửi lặp được, bên nhận dedupe. Trade-off: thêm bảng + publisher, vẫn cần dedupe phía nhận.
- **Exactly-once tuyệt đối** gần như không có khi qua mạng — đừng hứa.

#### 6) Trả lời phỏng vấn (VI)

`ON CONFLICT` và transaction chỉ bảo vệ dữ liệu trong DB của mình, không bảo vệ lời gọi ra ngoài. Muốn an toàn phải gửi idempotency key để bên nhận dedupe, hoặc dùng outbox rồi chấp nhận gửi lặp. Lab chỉ mô phỏng side effect bằng insert DB nên chưa chứng minh được phần ngoài.

#### 7) Interview answer (EN)

Transactions and `ON CONFLICT` protect my own database, not outbound calls. A retried job can still send the same email or charge twice. The safe pattern is an idempotency key that the receiver dedupes, or an outbox with at-least-once delivery and dedupe on the receiving side. This lab models the side effect as a database insert, so it says nothing about external effects.

### G3. `webhook_inbox` phình dần, cần retention/partition

#### 1) Tình huống cụ thể (minh hoạ)

- Mỗi webhook Shopify (kể cả loại bị `ignored_topic`) đều để lại một dòng `webhook_inbox` chứa **toàn bộ raw payload**.
- Một store nhiều đơn có thể sinh hàng trăm nghìn dòng/ngày; lab không có job dọn dẹp.

#### 2) Hậu quả thấy được

- Bảng và index `idx_webhook_inbox_pending_enqueue` tăng mãi; sweeper quét trên bảng lớn chậm dần.
- Backup/restore lâu, dung lượng đĩa tăng — nguy hiểm khi chạy chung VPS với app khác.

#### 3) Vì sao lab chấp nhận

- `RUN_TTL_MINUTES` mới chỉ dùng cho `runs`; chưa có cleanup job như lab 1 để giữ phạm vi phiếu gọn.

#### 4) Cách phát hiện trong production

- Metric `webhook_inbox_rows_total` + `pg_total_relation_size('webhook_inbox')`; alert theo ngưỡng dung lượng/độ trễ sweeper.
- Theo dõi `autovacuum` trên bảng lớn và tỉ lệ dead tuple.

#### 5) Cách sửa dứt điểm & trade-off

- **Retention job**: xoá dòng đã terminal quá N ngày (`DELETE ... WHERE process_status <> 'pending' AND received_at < now() - interval '30 days'`) theo batch. Trade-off: mất khả năng điều tra cũ.
- **Partition theo tháng** (`PARTITION BY RANGE (received_at)`) + drop partition cũ. Trade-off: migration và truy vấn phức tạp hơn.
- **Lưu payload ở object storage**, DB chỉ giữ metadata + key. Trade-off: thêm phụ thuộc, cần chính sách lifecycle.

#### 6) Trả lời phỏng vấn (VI)

Inbox bền vững là đúng, nhưng nó là bảng append-only chứa raw payload, nên phải có retention hoặc partition ngay từ đầu. Lab chưa làm vì muốn giữ phạm vi nhỏ; production sẽ chạy job xoá theo batch cho dòng đã terminal, hoặc partition theo thời gian và drop partition cũ, đồng thời đẩy payload lớn sang object storage.

#### 7) Interview answer (EN)

A durable inbox is the right call, but it's an append-only table holding raw payloads, so it needs retention or partitioning from day one. This lab leaves it out to keep scope small. In production I'd delete terminal rows in batches, or partition by `received_at` and drop old partitions, and push large payloads to object storage with a lifecycle policy.

### G4. Shopify bỏ cuộc sau 48 giờ — cần job reconciliation GraphQL

#### 1) Tình huống cụ thể (minh hoạ)

- Shopify retry webhook trong một cửa sổ giới hạn (tài liệu Shopify: khoảng 48 giờ). Sau đó họ **ngừng** gửi và đánh dấu webhook thất bại.
- Nếu app của mình chết quá lâu (hoặc row `pending` không bao giờ được sweep vì worker không chạy), sự kiện đó **không bao giờ** đến nữa.

#### 2) Hậu quả thấy được

- `customer_support_orders` thiếu bản cập nhật mới nhất nhưng không có dòng nào báo lỗi.
- Không có tín hiệu nào trong lab: metrics vẫn "sạch" vì webhook đơn giản là không tới.

#### 3) Vì sao lab chấp nhận

- Lab chỉ mô phỏng phía nhận, không gọi Shopify GraphQL (không có credential, không được tạo secret).
- Reconciliation cần quyền Admin API và lịch chạy — nằm ngoài phạm vi một lab local.

#### 4) Cách phát hiện trong production

- Đối soát theo `updated_at_min`: mỗi N phút gọi GraphQL `orders(query: "updated_at:>...")` và so với `source_updated_at` lớn nhất đã lưu; lệch → metric `webhook_gap_total`.
- Alert khi `webhook_inbox.pending` quá cũ (`received_at < now() - interval '10 minutes'`) — dấu hiệu worker/sweeper chết.
- So sánh `X-Shopify-Triggered-At` với `received_at` để thấy độ trễ.

#### 5) Cách sửa dứt điểm & trade-off

- **Scheduled reconciliation** (cron/queue delayed job) đọc GraphQL theo `updated_at_min`, upsert qua đúng pipeline projection (dùng lại hash + guard). Trade-off: tốn rate limit cost, cần cursor/watermark để không quét lại.
- **Đăng ký lại webhook + đối soát khi app khởi động lại** để bắt kịp khoảng thời gian chết. Trade-off: vẫn có cửa sổ mất sự kiện.
- **Webhook + polling song song** (polling là lưới an toàn, webhook là đường nhanh). Trade-off: trùng lặp — nhưng pipeline đã idempotent nên chấp nhận được.

#### 6) Trả lời phỏng vấn (VI)

Webhook là best-effort: Shopify chỉ retry trong khoảng 48 giờ rồi bỏ. Nếu hệ thống của mình chết lâu hơn, sự kiện mất vĩnh viễn và không có lỗi nào lộ ra. Vì vậy production phải có job reconciliation định kỳ gọi GraphQL theo `updated_at_min` rồi đẩy qua đúng pipeline idempotent, kèm alert khi inbox `pending` quá cũ.

#### 7) Interview answer (EN)

Webhooks are best-effort: Shopify retries for roughly 48 hours and then gives up, so if my system is down longer than that the event is gone and nothing errors. That's why production needs a scheduled reconciliation job that queries the GraphQL Admin API with `updated_at_min` and feeds the same idempotent pipeline, plus an alert when inbox rows stay `pending` for too long.

### G5. Request không có chữ ký vẫn chạm Postgres trước khi bị từ chối

#### 1) Tình huống cụ thể (minh hoạ)

- Lab ghi `received` / `rejected_hmac` vào bảng `run_metrics` theo `runId` để integration test và `GET /runs/:runId/metrics` kiểm chứng được.
- Vì vậy mỗi request — kể cả request rác không có chữ ký — đều đi qua Postgres: một `SELECT` kiểm tra `runs`, một `UPDATE run_metrics` cho `received`, rồi mới verify HMAC và trả `401` kèm `UPDATE` cho `rejected_hmac`.

#### 2) Hậu quả thấy được

- Người gửi không cần secret vẫn bắt API lấy connection từ pool và ghi DB. Traffic rác lớn có thể làm cạn pool, khiến webhook hợp lệ bị chậm hoặc `503` dù chữ ký đúng.

#### 3) Vì sao lab chấp nhận

- Counter nằm trong Postgres là lựa chọn có chủ đích để API và worker ở hai container cùng tăng một dòng và test đọc lại được. Lab chạy local, không có traffic rác.

#### 4) Cách phát hiện trong production

- Theo dõi tỉ lệ `rejected_hmac / received`, p99 độ trễ endpoint webhook và số connection đang chờ trong pool; alert khi reject tăng bất thường.

#### 5) Cách sửa dứt điểm & trade-off

- Verify HMAC **hoàn toàn trên RAM** trước mọi truy vấn Postgres; đếm reject bằng counter in-memory (Prometheus/StatsD) thay vì `run_metrics`.
- Chỉ sau khi verify thành công mới mở transaction/connection để ghi inbox. Trade-off: counter reject không còn truy vấn được bằng SQL trong test, phải đọc qua metrics endpoint.

#### 6) Trả lời phỏng vấn (VI)

Trong lab tôi ghi `rejected_hmac` vào Postgres để test và endpoint metrics kiểm chứng được, nhưng làm vậy nghĩa là request không có chữ ký vẫn tiêu tốn một connection và một lượt ghi DB trước khi bị từ chối. Production phải verify HMAC hoàn toàn trên RAM trước bất kỳ truy vấn nào, chỉ mở DB sau khi chữ ký hợp lệ; counter reject đẩy sang hệ metrics in-memory để traffic rác không thể làm cạn connection pool.

#### 7) Interview answer (EN)

This lab records `rejected_hmac` in Postgres so integration tests and the metrics endpoint can verify it, which means an unsigned request still consumes a database connection and a write before the `401`. In production I'd verify the HMAC entirely in memory first and only touch the database after the signature is valid, emitting the rejection counter to an in-memory metrics system so junk traffic cannot exhaust the connection pool.
