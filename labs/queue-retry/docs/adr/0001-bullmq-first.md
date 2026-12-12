# ADR 0001 — BullMQ trước, SQS (ElasticMQ) sau

- **Trạng thái:** chấp nhận
- **Ngày:** 2026-12-12

## Bối cảnh

Lab "Queue & Retry" cần một queue chạy thật trên VPS (Docker Compose) để dạy retry/backoff, DLQ/redrive, idempotency và worker chết giữa chừng.

## Quyết định

Làm bản **BullMQ 5+ (Redis)** trước. Bản **SQS qua ElasticMQ** làm sau như một adapter riêng.

## Lý do

- Khớp CV: đã dùng cả BullMQ lẫn SQS; BullMQ chạy local dễ (chỉ cần Redis), không phụ thuộc AWS.
- Đủ khái niệm cần dạy: lock/stalled job, attempts/backoff, custom DLQ, idempotency.
- ElasticMQ chỉ mô phỏng SQS, không chứng minh toàn bộ hành vi AWS.

## Phương án bỏ qua

- **ElasticMQ trước**: cần thêm container và không khớp thứ tự "BullMQ trước" trong roadmap.
- **Kafka**: quá nặng cho bài retry/DLQ đơn giản; sẽ có lab riêng.
- **Tự viết queue**: mất thời gian, không dạy được công cụ thật.

## Hệ quả / giới hạn

- BullMQ dùng lock/stalled, **không** có "visibility timeout" hay DLQ sẵn như SQS — không dùng thuật ngữ SQS cho BullMQ.
- `orders-dlq` là queue tự đặt tên, do code chuyển job khi hết attempts (BullMQ không có DLQ built-in).
- Bản SQS sau sẽ có sơ đồ trạng thái riêng.
