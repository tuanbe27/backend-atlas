# Tình huống lỗi

| Hiện tượng | Cách phân biệt | Xử lý trong lab |
|---|---|---|
| API sống nhưng chưa nhận việc | Live 200, ready 503 | Kiểm DB; nếu đang drain, không đưa request mới vào |
| Dừng làm mất đơn | T3: đối chiếu log SIGTERM, HTTP, mã thoát, số dòng theo run | Init và exec Node trực tiếp; đặt thời hạn lớn hơn request dự kiến |
| Mất đơn sau tạo lại container | T5: kiểm TTL và volume còn không | Phân biệt down và down -v, không dùng -v nếu cần giữ dữ liệu |
| Image phình, build lâu | T1/T8 đo Size và từng bước CACHED | Tách stage, giữ manifest trước source, bỏ dev-only ở runtime |
| Lộ bí mật qua lịch sử build | T7 dùng canary ngẫu nhiên | Lọc context, không dùng ARG/ENV cho secret |

## Giới hạn đã biết

- Không có Kubernetes probe, bộ điều phối hay tự động chuyển traffic.
  Healthcheck chỉ ghi trạng thái; không tự restart container khi unhealthy.
- Không ký image, không quét CVE. Có thể đánh giá Trivy/Grype sau. T7 chỉ là
  kiểm tra rò rỉ canary trong context, history và đường dẫn app, không thay
  thế kiểm toán mọi byte bên trong các layer hay SBOM.
- Số đo phụ thuộc runner CI, tốc độ registry và cache. Không suy rộng mẫu đo
  shell/npm cho mọi phiên bản. Bấm tắt quá sát hạn vẫn có thể mất request.
- Không có auth hay quota nhiều người dùng; chỉ dùng loopback, không đưa ra
  Internet. Xoá theo TTL chỉ hoạt động khi API có thể truy cập DB.

## Đối chiếu các lab đã có (main cec1cb4)

Đọc Dockerfile và compose của queue-retry (1), webhook (2), redis-concurrency (4),
kafka-outbox (5) và safe-rollout (8). **Không có** Dockerfile nào trong năm
lab này chạy root hay dùng shell `npm start` như đối chứng: cả năm có `USER node`
và exec Node. Điểm còn thiếu chung so với cấu hình Lab 9: Compose chưa khai báo
`init: true` cho API, base Node dùng tag thay vì ghim digest. Đây là nhận xét
tĩnh, không khẳng định các lab đó mất tín hiệu. Không sửa Dockerfile cũ.
Xem [ADR 0001](adr/0001-image-and-lifecycle.md) cho nguồn, ngày đọc và giới hạn so sánh.
