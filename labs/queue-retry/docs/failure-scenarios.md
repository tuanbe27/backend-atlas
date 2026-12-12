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
