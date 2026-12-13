# Lab 9 · Docker deployment

API NestJS 11 nhỏ trên Node 24, PostgreSQL 16 thật. Dùng cùng ứng dụng để so
hai cách đóng gói, đo request đang xử lý khi tắt, rồi tách liveness khỏi readiness.
Đây là bài học nền tảng, không triển khai ra máy chủ.

## Chạy cục bộ

Cần Node 24, Docker Engine Linux với BuildKit và Compose hiện đại. Chạy tại
`labs/docker-deploy`. API chỉ bind loopback 3009; DB **không** publish 5439 hay
bất kỳ port nào. Mật khẩu mặc định chỉ dùng cho DB dùng thử nội bộ; muốn đổi
thì đặt `LAB9_DB_PASSWORD` trước khi tạo volume.

```bash
docker compose up -d --build --wait
bash scripts/compose-smoke.sh
curl -i http://127.0.0.1:3009/health/live
curl -i http://127.0.0.1:3009/health/ready
curl -H 'content-type: application/json' \
  -d '{"runId":"9d531335-9739-402b-8b82-a03db7a8c475"}' \
  http://127.0.0.1:3009/orders
docker compose exec -T postgres psql -U lab -d orders -c 'table orders'
docker compose down
docker compose up -d --wait
docker compose exec -T postgres psql -U lab -d orders -c 'table orders'
# Chỉ khi muốn xoá toàn bộ dữ liệu thử của project lab:
docker compose down -v
docker compose up -d --wait
docker compose exec -T postgres psql -U lab -d orders -c 'table orders'
docker compose down -v
```

Sau `down` và `up`, đơn còn nếu chưa hết TTL. `down -v` xoá named volume,
lần lên sau migration tạo bảng trống. DB dừng không làm live đỏ; xem thử
`docker compose stop postgres` rồi `docker compose start postgres` và so 2 URL.

## Đo lại

```bash
npm ci && npm run build && npm test
npm run --silent benchmark
# Như CI, không retry:
LAB9_REPEAT=10 npm test
```

Jest điều khiển Docker CLI thật. Mỗi lượt test tạo project ngẫu nhiên, map
loopback cổng động, tạo volume riêng và dọn cả hai image thử. Không chạy
`down -v` trên project của người dùng. Bản naive chỉ dùng làm đối chứng trong
test, có chủ đích chạy root, shell + npm và đưa **canary giả** vào ARG/ENV.
Không truyền bí mật thật vào build.

| Test | Kiểm gì | Bằng chứng |
|---|---|---|
| T1 | Size và liệt kê /app so với đường dẫn dev-only trong lock | T1.json |
| T2 | UID, cấu hình runtime và ghi thật vào /app, /tmp | T2.json |
| T3 | HTTP 102 → docker stop → response, mã thoát, log và số dòng đã ghi | T3.json |
| T4 | Thứ tự DB healthy/API start; rớt và khôi phục DB | T4.json |
| T5 | Dòng DB qua down so với down -v | T5.json |
| T6 | Network internal, không bind DB; container ngoài thử TCP theo IP | T6.json |
| T7 | History, file runtime và context có chứa canary không | T7.json |
| T8 | Đổi source trên bản tạm và đọc CACHED của chính bước npm ci | T8.json |

Để tự kiểm từng test thật sự phát hiện lỗi, chạy `bash scripts/check-mutations.sh`
trên Linux. Script chỉ đổi bản sao tạm, kiểm đúng dấu hiệu lỗi từng trường hợp rồi
xoá bản sao; không đổi app gốc. Lệnh này dùng lại cache để tiết kiệm thời gian.

Kết quả cục bộ trong `measurements/`. CI xuất artifact `docker-deploy-measurements`.
Không tạo trace fixture: bằng chứng là [benchmark](docs/benchmark.md) của
[CI 49176791367, lần 1](https://github.com/tuanbe27/backend-atlas/actions/runs/49176791367/attempts/1)
ở commit `abea1d0`. Để tái tạo cả link nguồn khi render từ JSON, đặt
`GITHUB_SERVER_URL=https://github.com`, `GITHUB_REPOSITORY=tuanbe27/backend-atlas`
và `GITHUB_RUN_ID=49176791367`. Số đo lần khác có thể khác.
Xem [kiến trúc](docs/architecture.md), [quyết định và nguồn](docs/adr/0001-image-and-lifecycle.md),
[các tình huống lỗi](docs/failure-scenarios.md).
