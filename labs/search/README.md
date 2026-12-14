# Lab 7 — Elasticsearch: tìm catalog tiếng Việt

Lab mô phỏng tìm kiếm trên một danh mục sản phẩm giả định với một node Elasticsearch **chạy cục bộ**. Kafka lưu lịch sử, Elasticsearch là bản chiếu tìm kiếm, không phải cơ sở dữ liệu chính. Không phụ thuộc Lab 5 đang chạy. Không triển khai cấu hình này lên Internet.

## Chạy thử

Từ `labs/search`, dùng Docker Compose v2 và Node 24:

```sh
docker compose -p atlas-search up -d --build --wait
bash scripts/compose-smoke.sh
curl -s localhost:3007/metrics
docker compose -p atlas-search down -v
```

Chỉ API `127.0.0.1:3007` được publish. **Không** mở 5437: PostgreSQL, Kafka và ES chỉ ở mạng nội bộ, kể cả khi chạy test. ES không xác thực trong lab này. Dữ liệu tạm, không có cam kết tồn tại sau khi khởi động lại dịch vụ. Xoá cả stack với lệnh cuối để thử lại từ đầu.

```sh
# Linux x86_64 với Docker và Node 24 (ví dụ Codespace). Không dùng node_modules từ Windows.
npm ci && npm run build && npm test
npm run test:repeat   # T4–T8, 10 vòng liên tiếp, lỗi là dừng
npm run trace:export  # ghi lại 5 fixture tại trace-fixtures/; không thay fixture CI khi commit
```

Testcontainers tạo project Compose riêng và chạy Jest trong container Node cùng mạng. Trình chạy kiểm Docker inspect trước cả T1. Không mount socket Docker vào API hay runner. Không cần bật LAB_MODE trên host.

## Hợp đồng topic

`POST /runs` trả `runId`; `run8` là tám ký tự đầu. Topic `se.<run8>.products` có 3 partition, key `productId` UTF-8, version số nguyên dương tăng theo ID duy nhất **trên mọi shop**. DLT `se.<run8>.dlt` một partition, cùng key, lưu event gốc, partition, offset, số lần và lỗi. API nhận mảng 1–1.000 sản phẩm; tự gắn UUID `eventId` và thời gian ISO UTC `occurredAt` vào từng phần tử trước khi gửi.

```sh
curl -s -X POST localhost:3007/runs
# Thay bằng runId vừa nhận.
id=...
curl -s "localhost:3007/runs/$id/products" -H 'content-type: application/json' -d '[{
  "type":"product.upserted","productId":"p1","shop":"demo.myshopify.com","version":1,
  "data":{"title":"Áo thun cotton","description":"Cotton","sku":"SKU-1",
          "priceCents":1500,"tags":["blue"],"status":"active"}
}]'
curl -s "localhost:3007/runs/$id/search?q=ao%20thun&shop=demo.myshopify.com&tag=blue"
curl -s -X POST "localhost:3007/runs/$id/reindex"
curl -s "localhost:3007/runs/$id/state"
curl -N "localhost:3007/runs/$id/trace"
```

`product.deleted` dùng cùng schema với `data.status=deleted` và version mới. Đây là tombstone có version, không phải xóa vật lý. Search trả tối đa 50 hit, kèm `_score`, `_version`, `matchedFields`. Xem `GET /health`, `GET /metrics` (JSON toàn lab); `state` cho từng run gồm alias, số doc active, lag, DLT và counters.

## Đọc tiếp

- [Luồng dữ liệu và ranh giới commit](docs/architecture.md)
- [ADR 0001: nguồn, license và lựa chọn client](docs/adr/0001-search.md)
- [Kịch bản lỗi và giới hạn](docs/failure-scenarios.md)
- [Đo minh hoạ](docs/benchmark.md)
