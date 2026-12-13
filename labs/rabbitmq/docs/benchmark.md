# Benchmark RabbitMQ (minh hoạ)

Đo 14/12/2026 lúc 06:19 UTC+7 trên GitHub Codespace dùng chung: Ubuntu 24.04.5 LTS, 2 vCPU AMD EPYC 7763, 7,8 GiB RAM, Docker 29.9.2-2, Compose v5.6.1, Node 24.22.2. Load average 1 phút trước khi chạy là 18,65. Đây là số đo một lô trên máy bận, **không phải năng lực production**.

Image API và consumer được build từ [`706d52a`](https://github.com/tuanbe27/backend-atlas/commit/706d52a60e79b2a3bc4eec37596acbc60cd8b128). [Script benchmark](../scripts/benchmark.sh) giữ nguyên ở `39017db`, bản đã bổ sung đối chứng âm cho confirm. Không bật fault khi đo. Chạy sau smoke test với một API, một consumer, một broker, một Postgres trong Compose. API, consumer và DB mỗi service tối đa 0,75 CPU và 384 MiB. RabbitMQ tối đa 1 CPU và 768 MiB.

| Chỉ số | Đo được |
|---|---:|
| HTTP POST /notify | 100 request, 4 kết nối, pipelining 1 |
| Thời gian, thông lượng HTTP | 3,04 s; 100 / 3,04 = 32,89 req/s |
| Lỗi mạng / HTTP ngoài 2xx | 0 / 0 |
| Ack, dòng DB | 100 / 100 |
| Từ lúc chuẩn bị POST đến lúc ghi thông báo, p50 / p95 | 1.254 / 2.316 ms |
| RAM broker, trước / sau | 125,7 / 195 MiB |

Autocannon tạo UUID riêng cho từng POST tới `order.created.email`. Ghép UUID với `notifications_sent.sent_at` và trừ thời gian client bắt đầu gửi (cùng đồng hồ host), sắp tăng rồi lấy phần tử hạng 50 và 95. `sent_at` là thời điểm insert, không phải lúc commit hoặc gửi email thật. Độ trễ này gồm thời gian xếp hàng và không phải độ trễ HTTP. Hai lần `docker stats --no-stream` không đo RAM đỉnh.

Tái hiện từ `labs/rabbitmq` với Docker và Node 24:

```sh
npm ci
docker compose --profile rabbitmq up -d --build --wait
bash scripts/compose-smoke.sh
bash scripts/benchmark.sh
docker compose --profile rabbitmq down
```

## So sánh prefetch riêng, không gộp với benchmark HTTP

T3 trong [bộ kiểm thử](../src/rabbitmq.integration.test.ts) dùng hai consumer và 100 tin cho **mỗi** cấu hình. Ở [CI trên nhánh](https://github.com/tuanbe27/backend-atlas/actions/runs/49177253676/job/151281516013), prefetch 1 cho tỷ lệ nhanh/chậm 99/1 so với 50/50 khi đặt 0; consumer chậm còn giữ lần lượt 1 và 50 delivery chưa ack lúc đếm đủ 100 lần giao. Không gán cứng tỷ lệ này cho máy khác. [Prefetch 4.2](https://www.rabbitmq.com/docs/4.2/consumer-prefetch), đọc 14/12/2026.
