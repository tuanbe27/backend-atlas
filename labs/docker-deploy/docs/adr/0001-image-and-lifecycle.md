# ADR 0001 — Đo hai cách đóng gói và vòng đời của cùng một API

## Bối cảnh

Lab 9 là lab nền tảng, không phải số liệu production. Cần quan sát cả Dockerfile,
cấu hình Compose, request đang chạy và dòng thật trong PostgreSQL. Không dùng mock.
Tất cả nguồn dưới đây được kiểm ngày **14/12/2026 (UTC+7)**, trước khi viết app.

## Quyết định

- Dùng cùng [Docker Official Image Node](https://hub.docker.com/_/node) cho đối chứng
  và bản tối ưu để không lẫn hiệu ứng đổi distro với tách stage. Trên Codespace
  Linux/amd64: `docker pull` rồi `docker image inspect --format '{{.Size}}'` và
  chạy binary trong container cho kết quả:

| Image ghim | Phiên bản thực | Size (byte, không phải kích thước tải) |
|---|---|---:|
| `node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8` | Node 24.24.0 | 330760086 |
| `postgres:16-bookworm@sha256:cd0e9518bda5f2ea667ff84d22795d089720c883f288e215d97ce57437e8ef37` | PostgreSQL 16.16 | 641653986 |

- [Dockerfile Node](https://github.com/nodejs/docker-node/blob/main/LICENSE) và
  [Node](https://github.com/nodejs/node/blob/main/LICENSE): MIT, kèm điều khoản của các
  thành phần đóng gói. [Image Postgres chính thức](https://hub.docker.com/_/postgres),
  [mã đóng gói](https://github.com/docker-library/postgres/blob/master/LICENSE) MIT;
  DB theo [PostgreSQL License](https://www.postgresql.org/about/licence/).
  Đây không phải một giấy phép chung cho mọi gói Debian trong hai image.
- Dùng Jest gọi Docker CLI + Compose trên host để đo được chính `docker stop`,
  `history`, mạng, volume và cache BuildKit. Đây là lựa chọn script CI của Lab 9,
  không cần thêm SDK Docker/Testcontainers hay native addon vào app.
  Dự án còn được duy trì: [Moby v29.10.2](https://github.com/moby/moby/releases/tag/docker-v29.10.2)
  (10/12/2026), [Compose v5.8.1](https://github.com/docker/compose/releases/tag/v5.8.1)
  (27/11/2026), bản phát hành mới nhất khi kiểm. Dùng binary có sẵn ở host, không
  đặt Docker socket trong container.
- Registry npm (trường `time`, UTC): [pg 8.23.1](https://registry.npmjs.org/pg)
  30/09/2026 và [nestjs-pino 5.3.2](https://registry.npmjs.org/nestjs-pino)
  17/11/2026 là bản mới nhất khi kiểm, MIT. [pg dùng JS](https://node-postgres.com/features/native),
  không chọn `pg-native` nên không cần prebuilt libpq cho image. Giữ
  [Nest 11.2.12](https://registry.npmjs.org/@nestjs%2fcore) (25/11, mới nhất
  toàn bộ là 12.6.3 ngày 26/11) và [Jest 29.7](https://registry.npmjs.org/jest)
  như Lab 5 (Jest mới nhất 30.5.2, 18/09). Jest chỉ chạy ở host.
- [Compose spec](https://github.com/compose-spec/compose-spec/blob/main/spec.md):
  `depends_on.condition: service_healthy` chờ DB qua `healthcheck` **lúc khởi động**;
  không theo dõi giúp các lần DB rớt sau đó. API có `read_only`, `tmpfs` ở `/tmp`,
  `cap_drop: [ALL]` và `security_opt: [no-new-privileges:true]`
  ([Docker run](https://docs.docker.com/reference/cli/docker/container/run/)).
  [Network nội bộ](https://docs.docker.com/reference/compose-file/networks/#internal)
  chỉ nối API và DB. Không publish cổng DB. [Compose down](https://docs.docker.com/reference/cli/docker/compose/down/)
  giữ named volume trừ khi yêu cầu `-v`.
- [Docker stop](https://docs.docker.com/reference/cli/docker/container/stop/) gửi
  SIGTERM mặc định tới process chính, quá hạn mới SIGKILL. Linux xử lý đặc biệt
  [PID 1](https://docs.docker.com/reference/cli/docker/container/run/#stop-signal):
  không thể trông chờ hành vi mặc định của tín hiệu như process thông thường.
  `init: true` đặt init ở PID 1 để thu hồi process con và chuyển tín hiệu; dùng
  [exec form](https://docs.docker.com/reference/dockerfile/#cmd) cho Node
  ngay bên dưới. Khi đăng ký [listener SIGTERM](https://nodejs.org/docs/latest-v24.x/api/process.html#signal-events)
  Node bỏ hành vi thoát mặc định, app phải chủ động ngưng nhận việc, chờ, đóng pool và thoát.
  Không suy diễn đường tín hiệu qua shell/npm; đo ở T3.
- [HEALTHCHECK](https://docs.docker.com/reference/dockerfile/#healthcheck) cập nhật
  health status, **không tự restart**. [Restart policy Docker](https://docs.docker.com/engine/containers/start-containers-automatically/)
  phản ứng khi container dừng, không chữa process còn chạy nhưng unhealthy.
  Liveness chỉ kiểm process trả lời; readiness còn kiểm DB và trạng thái drain.

## Phương án đã cân nhắc

Alpine nhỏ nhưng đổi sang musl; distroless giảm công cụ trong runtime nhưng làm
khó bài kiểm tra trực tiếp `id` và liệt kê file. Chọn Bookworm slim dùng glibc
cho cả hai bản. Giữ bản một stage, root, shell/npm để đo, không đưa vào Compose chính.

## Hệ quả

[Đặt manifest trước source](https://docs.docker.com/build/cache/optimize/) để thay
source không làm mất cache cài gói. Tách stage và bỏ devDependencies giảm phần mang
sang runtime, không bảo đảm an toàn. Không đưa bí mật qua
[ARG/ENV](https://docs.docker.com/build/building/secrets/); chỉ dùng chuỗi giả ngẫu
nhiên trong thí nghiệm đối chứng. Digest cần cập nhật chủ động; kết quả phụ thuộc
builder và runner, phải chạy lại thay vì suy từ tag.
