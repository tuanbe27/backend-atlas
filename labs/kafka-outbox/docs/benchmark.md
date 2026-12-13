# Benchmark minh hoạ · Lab 5

Đo ngày 14/12/2026 (UTC+7) trong GitHub Codespaces Linux x86_64, 2 vCPU, 7,8 GiB RAM, Node 24.22.2, Docker 29.9.2-2. Chạy bằng `bash scripts/benchmark.sh` sau `docker compose --profile kafka up -d --build`, smoke và `npm ci`. Một relay, hai projector; cùng máy còn chạy các suite Testcontainers. Không xem đây là công suất tối đa hay số liệu production.

| Phép đo | Kết quả lần chạy này |
|---|---:|
| autocannon, 4 connection, pipelining 1, 100 POST /runs/:id/orders | 100 thành công, 0 lỗi, 0 non-2xx |
| Thời gian trả lời 100 request | 5,06 s |
| Throughput API (100 / 5,06) | 19,76 request/s |
| Đã vào projection, outbox hết chờ và lag = 0 | 100/100 |
| Tạo đơn → ghi projection p50 / p95 | 3.189,242 / 4.956,0235 ms |
| Kafka trước tải / sau khi xử lý hết | 301,1 / 317,5 MiB |

[Script](../scripts/benchmark.sh) dùng một run mới, không PATCH, nên orders.updated_at là mốc insert. Hai mốc dùng clock_timestamp() của cùng Postgres, percentile_cont tính trên order_projection.applied_at trừ mốc đó. Thời gian này bao gồm chờ relay và consumer tham gia group mới; không phải latency HTTP và cũng không phải thời gian commit offset.

RAM là hai mẫu `docker stats --no-stream` của **container Kafka**, không phải heap JVM hay đỉnh RAM. [Compose](../compose.yaml) đặt heap 256–512 MiB, mem_limit 1 GiB, 1 CPU, 256 PID, một broker/controller KRaft. Cùng lệnh trên máy rảnh có thể ra số khác.

## Đo lại khi máy rảnh

Cùng ngày, sau khi dừng tất cả suite và các lượt tắt cơ chế, dựng lại Compose từ volume trắng, chạy smoke rồi cùng script trên 100 đơn mới. Không chạy tải khác trong Codespace. Autocannon hoàn tất 100/100, 0 lỗi và 0 non-2xx, trong **2,01 s** (**49,75 request/s**). PostgreSQL ghi nhận 100 projection: **p50 559,83 ms** và **p95 756,5254 ms**. Hai mẫu docker stats của Kafka: **241,1 MiB** ngay trước tải, **233,6 MiB** khi projection đủ và lag về 0. Hai mẫu tức thời có thể giảm; không suy ra đỉnh RAM hoặc chi phí RAM mỗi đơn.
