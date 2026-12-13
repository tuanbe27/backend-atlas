# ADR 0002 — Refresh một lượt bằng row lock

Khoá đúng dòng token, đọc lại sau khi có khoá, rồi refresh nếu vẫn cần. Advisory lock cần quy ước mọi code path cùng lấy đúng khóa; Redis lock (Lab 4) thêm lease, fencing và một hệ thống nữa. Row lock đặt điều phối cạnh dữ liệu nhưng giữ connection trong lúc HTTP. Mặc định mỗi lần gọi HTTP timeout 3 giây, thấp hơn thời gian chờ lock 5 giây; chuỗi retry có thể giữ lock lâu hơn 5 giây. Caller chờ quá ngưỡng nhận 503. `WHERE token_version=...` vẫn bảo vệ đường ghi khác, job tay hoặc lần tái cấu trúc bỏ lock.
