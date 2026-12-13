# Kiến trúc

```mermaid
flowchart LR
  Client[HTTP / SSE] --> A[Nest API A]
  Client --> B[Nest API B]
  A & B --> PG[(Postgres 16)]
  A & B --> R[(Redis 7)]
  A & B --> Fake[Admin API giả lập]
  R -->|pub/sub từng run| SSE[Trace SSE]
  SSE --> Client
```

- **A. Cache-aside:** đọc Redis; miss thì tổng hợp bảng `shop_orders` trong Postgres, rồi SET summary với TTL có jitter. Ghi order xong mới DEL summary. Cache không phải nguồn sự thật.
- **B. Stampede:** naive không phối hợp. Chế độ lock gộp kiểm lại cache và SET NX PX trong một thao tác Redis; người thắng đọc Postgres, những người còn lại polling với thời hạn. Khoá hết hạn và cache trống thì waiter có thể thử lại.
- **C. Đồng bộ:** Redis cấp fence và lease. Sau khi làm việc, ghi inventory và trạng thái lần chạy trong một transaction. Điều kiện `last_fence < fence` ở Postgres bảo vệ nơi ghi kể cả khi lease đã mất. Nhả bằng so sánh owner và xoá nguyên tử.
- **D. Bucket:** mỗi shop và run có một hash. Lua dùng `TIME`, nạp đến capacity, trừ một token nếu đủ, ghi lại TTL và trả kết quả. API trả 429 + Retry-After nếu không đủ. Các giá trị mặc định 40 / 2s⁻¹ là **minh hoạ** lấy cảm hứng từ REST Admin API, không mô phỏng Shopify GraphQL.
- **Phân vùng:** khoá, summary, fence và bucket có prefix `rc:{runId}:`. Mỗi run có counter bền trong Postgres; trace đi qua Redis pub/sub và không lưu riêng trong Redis.
