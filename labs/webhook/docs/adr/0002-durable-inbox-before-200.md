# ADR 0002 — Ghi `webhook_inbox` bền vững **trước** khi trả `200`

- **Trạng thái:** chấp nhận
- **Ngày:** 2026-12-12

## Bối cảnh

Webhook Shopify là at-least-once và có cửa sổ retry giới hạn (khoảng 48 giờ). API phải trả lời nhanh (Shopify coi timeout là thất bại), nhưng việc xử lý thật (upsert đơn, side effect) thì chậm và có thể lỗi.

Ba lựa chọn:

1. Xử lý đồng bộ trong request rồi trả `200`.
2. Đẩy job vào Redis (BullMQ) rồi trả `200` ngay.
3. Ghi một dòng `webhook_inbox` trong Postgres rồi mới trả `200`, sau đó enqueue.

## Quyết định

Chọn **3**. Thứ tự bắt buộc:

1. verify HMAC (sai → `401`, không ghi gì);
2. `INSERT INTO webhook_inbox ... ON CONFLICT (run_id, webhook_id) DO NOTHING RETURNING id`;
3. conflict → `200 {"status":"duplicate"}` + `duplicate_delivery`;
4. insert thành công → `queue.add('process-webhook', {runId, webhookId}, { jobId: '${runId}__${webhookId}' })`;
5. enqueue lỗi → **vẫn** `200 {"status":"accepted","enqueued":false}`, dòng inbox giữ `enqueue_status='pending'`;
6. nếu ghi Postgres lỗi → `503`/`500`, **tuyệt đối không** `200`.

## Lý do

- Trả `200` là lời hứa "tôi đã nhận trách nhiệm về sự kiện này". Nếu chỉ đẩy vào Redis, Redis restart/eviction hoặc API chết ngay sau `queue.add` là webhook mất mà Shopify tin rằng đã giao xong.
- Postgres là nguồn sự thật của lab: transaction, unique constraint, `ON CONFLICT` đều có sẵn; Redis chỉ là queue tạm.
- Tách "đã nhận" khỏi "đã xử lý" cho phép trả lời nhanh (chỉ 1 INSERT) mà vẫn bền vững.
- Khi enqueue lỗi, dòng `pending` là **hợp đồng phục hồi**: sweeper (timer nền `SWEEP_INTERVAL_MS` + endpoint `POST /runs/:runId/sweeper/tick`) đẩy bù. Vì vậy trả `200` ở bước 5 là đúng, không phải nuốt lỗi.

## Phương án bỏ qua

- **Xử lý đồng bộ**: request chậm, lỗi side effect làm Shopify retry toàn bộ, không có chỗ replay an toàn.
- **Chỉ enqueue Redis**: nhanh nhất nhưng không bền; không có cách biết webhook nào đã nhận mà chưa xử lý.
- **Trả `202` rồi ghi sau (fire-and-forget)**: nếu ghi lỗi thì đã trả lời thành công — vi phạm yêu cầu "không trả 200 khi chưa lưu".
- **Ghi inbox + enqueue trong cùng transaction**: `queue.add` là I/O sang Redis, không tham gia transaction Postgres; chỉ tạo cảm giác nguyên tử.

## Hệ quả / giới hạn

- Thêm 1 round-trip Postgres vào đường nóng của webhook — chấp nhận được, đổi lấy khả năng phục hồi.
- Cần sweeper chạy thường xuyên; nếu cả API và worker cùng chết, dòng `pending` sẽ nằm chờ (được ghi ở [failure-scenarios G4](../failure-scenarios.md#g4-shopify-bỏ-cuộc-sau-48-giờ--cần-job-reconciliation-graphql)).
- `webhook_inbox` là bảng append-only → cần retention/partition ([G3](../failure-scenarios.md#g3-webhook_inbox-phình-dần-cần-retentionpartition)).
- Test chứng minh: T6 (enqueue-error → sweeper → processed) và nhánh DB lỗi trả `>= 500`.
