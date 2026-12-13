# Đo minh hoạ — không phải số liệu production

Codespace Linux x86_64, Docker báo 2 CPU, 7.8 GiB RAM, dùng chung cho các lab. Ngày 14/12/2026 (UTC+7). Đo khi cả ba service đã healthy, sau lúc chạy Jest khoảng bảy giây, không phải đỉnh bộ nhớ. ES heap 512 MiB, tmpfs dành cho dữ liệu tối đa 384 MiB.

| Container | `docker stats --no-stream` | Giới hạn |
|---|---:|---:|
| Elasticsearch 9.6.0 | 945.2 MiB | 1.5 GiB |
| Apache Kafka 4.2.0 | 255.7 MiB | 1 GiB |
| PostgreSQL 16 | 22.77 MiB | 384 MiB |
| Runner Jest | 151.5 MiB | 1.25 GiB |

Chạy `npm test`, ở terminal thứ hai khi runner đã lên dùng:

```sh
docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' | grep '^se-'
```

T2 in điểm xếp hạng cho bốn title. T7 in số lượt tìm, lỗi và kết quả rỗng khi đổi alias; không coi số lượt này là throughput vì phụ thuộc tài nguyên máy và thời gian đọc lại topic.
