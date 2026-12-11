# Lab 1 — Queue & Retry (BullMQ)

Lab chạy thật cho chủ đề **Queue & Retry**: API → BullMQ → worker → Postgres.
Bản này (P2-1) là khung package + Compose; luồng xử lý job sẽ được bổ sung ở các phiếu sau.

## Chạy thử

Từ thư mục gốc repo:

```bash
docker compose -f labs/queue-retry/compose.yaml --profile queue up -d --build
```

Kiểm tra API:

```bash
curl -s http://localhost:3001/health
# {"status":"ok"}
```

## Xoá dữ liệu

```bash
docker compose -f labs/queue-retry/compose.yaml --profile queue down -v
```

`-v` xoá cả volume Postgres (toàn bộ dữ liệu lab).

## Phát triển local

```bash
cd labs/queue-retry
npm ci
npm run build
npm test
```

Yêu cầu: Node 24, npm 11.
