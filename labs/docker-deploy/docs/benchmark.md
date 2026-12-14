# Lab 9 — Số đo minh hoạ

[CI 49176791367](https://github.com/tuanbe27/backend-atlas/actions/runs/49176791367). Nguồn: tám JSON trong artifact `docker-deploy-measurements`.
Dùng `npm run --silent benchmark` trong thư mục lab sau khi đặt các JSON dưới `measurements/`.
Docker Engine 29.4.2, driver overlayfs; base Node ghim ở ADR 0001:
81288943 byte. Dùng cùng trường Size của docker image inspect trên **một**
runner, không lấy số byte trên Codespace trừ số byte trên CI hay suy ra dung lượng
tải từ registry. Nguồn: [docker image inspect](https://docs.docker.com/reference/cli/docker/image/inspect/)
và [image store](https://docs.docker.com/engine/storage/containerd/) (đọc 14/12/2026).
Không phải benchmark production. Cùng base Linux, cùng source; thời gian bao gồm
Docker CLI, phụ thuộc cache, mạng và tải runner. Build đầu dùng `--no-cache`, không
ép tải lại base. Thời gian dừng tính từ khi gọi `docker stop -t 8` tới khi CLI trả về,
sau HTTP 102 xác nhận đơn hàng đã bắt đầu chờ 2 giây.

| Phép đo | Một stage, shell/npm | Tách stage, init + Node |
|---|---:|---:|
| T1 · Size (byte) | 105983626 | 84573668 (giảm 20.2%) |
| T8 · Build đầu (ms) | 10284 | 21641 |
| T8 · Đổi một file source (ms) | không đo | 1683 |
| T3 · Dừng (ms), 10 lượt | 8271, 8170, 8298, 8169, 8245, 8228, 8161, 8290, 8153, 8148 | 2159, 2126, 2233, 2396, 2130, 2135, 2135, 2130, 2225, 2125 |
| T3 · HTTP | 200, 200, 200, 200, 200, 200, 200, 200, 200, 200 | 200, 200, 200, 200, 200, 200, 200, 200, 200, 200 |
| T3 · Exit | 137, 137, 137, 137, 137, 137, 137, 137, 137, 137 | 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 |
| T3 · Node ghi nhận SIGTERM | 0/10 | 10/10 |
| T3 · Exit 137 (SIGKILL), không OOM | 10 | 0 |
| T3 · Số dòng theo run sau stop | 1, 1, 1, 1, 1, 1, 1, 1, 1, 1 | 1, 1, 1, 1, 1, 1, 1, 1, 1, 1 |
| T7 · Giá trị giả trong history | có | không |

- T1: liệt kê 5122 đường dẫn trong /app, còn 0/270 đường dẫn dev.
- T2: UID 1000; read-only: có; thử ghi /app: EROFS. /tmp ghi được.
- T3: grace 6000 ms. Cây process (PID 1 → con trực tiếp) lượt đầu:
  sh → npm start và docker-init → node. Từng lượt kiểm ready và đơn mới trả 503 khi drain.
  Tín hiệu tới Node được xác nhận qua log listener, không suy từ exit code của shell.
- T4: DB healthy 2026-12-13T23:11:26.026133989Z, API start 2026-12-13T23:11:26.474883314Z. Live/ready:
  200/200 → 200/503 → 200/200.
- T5: số dòng ban đầu / sau down / sau down -v: 1 / 1 / 0.
- T6: mạng internal: có, API ready 200, container khác: timeout.
- T7: context lọc canary: có, danh sách runtime sạch: có.
- T8: cache BuildKit deps: có, runtime: có, chạy lại compile: có.
