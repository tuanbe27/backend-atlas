# Luồng xử lý

```text
127.0.0.1:3009 → init → node dist/main.js → pg Pool → postgres:5432 → orders (named volume)
                  API: default + db                   chỉ network db (internal)
```

- Khi Compose tạo stack, pg_isready dùng TCP. API đợi DB healthy, chạy
  `migrations/001_init.sql` rồi mới lắng nghe. `POST /orders` chỉ nhận
  `{runId: UUID}`, tạo orderId mới, trả 200 sau INSERT. TTL mặc định 30 phút
  (`RUN_TTL_MINUTES` 1–1440), dọn lúc khởi động và mỗi 30 giây khi API hoạt động.
- `GET /health/live` là đích Docker HEALTHCHECK. `GET /health/ready` còn cần
  `SELECT 1` và chưa tắt. Kiểm tra thứ hai không được dùng làm liveness.
- Khi có SIGTERM, đánh dấu drain trước, chặn công việc mới bằng 503. Giữ cổng
  phục vụ probe trong lúc chờ các response đang xử lý kết thúc, rồi ngừng lắng
  nghe, đóng pool và thoát 0. Hạn chờ `SHUTDOWN_GRACE_MS` từ 1–9000 ms (mặc
  định 6000), dưới `stop_grace_period: 10s`. Quá hạn sẽ cắt kết nối thay vì
  chờ vô hạn. Không bảo đảm dữ liệu của request đã bị cắt.
- Khi `LAB_MODE=true`, `POST /__lab/slow-order` báo HTTP 102 rồi chờ 2 giây
  trước khi ghi cùng kiểu đơn. Đây là điểm đồng bộ của test, không dùng sleep
  để đoán request đã vào hay chưa. Mặc định route trả 404.

Xem [ADR 0001](adr/0001-image-and-lifecycle.md) để đối chiếu ngữ nghĩa Docker
và Node với tài liệu gốc (đọc 14/12/2026).
