# Benchmark — Queue & Retry (BullMQ)

> **Lưu ý:** đây là kết quả trên máy cá nhân, **không phải benchmark production**. Số liệu do người chạy điền, dùng để so sánh tương đối giữa các lần chạy của chính lab này.

## Cấu hình máy (điền khi chạy)

- CPU: `...`
- RAM: `...`
- OS: `...`
- Docker: `...`
- Node: `...`

## Cách chạy

```bash
# từ thư mục labs/queue-retry, sau khi đã docker compose up -d --build
API_URL=http://127.0.0.1:3001 ORDERS=100 CONCURRENCY=10 node loadtest/run.mjs
```

## Kết quả (điền khi chạy)

| Chỉ số | Giá trị |
|---|---|
| Số order | `...` |
| Concurrency | `...` |
| Thời gian enqueue tổng | `... ms` |
| Latency p50 | `... ms` |
| Latency p95 | `... ms` |
| Thời gian drain backlog | `... ms` |
| Số lỗi | `...` |
