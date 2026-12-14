# Từ Kafka tới alias đọc

```mermaid
flowchart LR
  API[NestJS :3007] -->|key productId| K[Kafka products ×3]
  K --> I[indexer.run8]
  I -->|bulk external| W[products-write]
  W --> V1[products_v1]
  I -->|quá số lần| D[Kafka DLT]
  K --> J[indexer-v2.run8]
  J -->|đọc từ đầu| V2[products_v2]
  API -->|multi_match + filters| R[products-read]
  R --> V1
  R -. sau swap .-> V2
  W -. sau swap .-> V2
  API --> P[(Postgres runs)]
  I -->|metrics, DLT, NOTIFY| P
```

Tên vật lý index/alias thêm tiền tố `<run8>-` để không lẫn shop giữa các run. Mỗi đợt ghi được Kafka xác nhận trước khi API spawn worker. Worker đọc tới high watermark đã chụp, gom tối đa 100 bản ghi mỗi bulk. Mỗi nhóm có đúng một worker sở hữu thủ công 3 partition, dùng offset lưu ở broker, không tham gia phân bổ lại tự động. Bởi vậy danh sách thành viên đăng ký rỗng. Không có offset thì đọc từ 0. Dữ liệu được kiểm tra trước khi đưa lên topic riêng.

Kiểm từng item: thành công ghi dấu vết, xung đột 409 đối chiếu version để tách giao trùng và giao cũ; lỗi khác chỉ thử lại item đó. Quá giới hạn phải được broker xác nhận trên DLT và ghi Postgres rồi mới commit offset kế tiếp của từng partition. Một bulk không phải transaction. Worker chết bằng SIGKILL sau bulk thì API khởi động worker khác đọc lại. Không đạt exactly once cho trace hoặc DLT.

Reindex tạo v2 thêm `description.folded`. Group mới đọc từ đầu trong khi nhóm cũ vẫn phục vụ ghi vào v1. Chỉ khoá hàng đợi ghi của run khi chốt phần đuôi; độc giả không dùng khoá. Kiểm lag, refresh v2, đổi cả hai alias trong một lệnh rồi dùng group v2 cho các lượt ghi tiếp, không chạy group cũ nữa. Nếu reindex bị gián đoạn trước swap thì có thể gọi lại để tiếp tục từ offset đã lưu.

Trace SSE lấy từ PostgreSQL LISTEN/NOTIFY. Recorder chỉ chạy nếu có thư mục export. Mỗi step đọc snapshot thật nối tiếp sau khi nhận notification, có thể thấy trạng thái muộn hơn sự kiện. T7 kiểm 1.000 sản phẩm, khi xuất fixture chỉ dùng 50 sản phẩm ban đầu. Xem `snapshotScope` trong file để biết phạm vi. Nguồn về semantics: [ADR 0001](adr/0001-search.md).
