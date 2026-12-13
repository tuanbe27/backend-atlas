# ADR 0002 — Refresh một lượt với row lock và version

- **Trạng thái:** Chấp nhận

## Bối cảnh

Hai instance có thể cùng thấy access token của một shop sắp hết hạn. Nếu cùng refresh thì tăng lượt gọi upstream và có nguy cơ ghi đè kết quả mới. Lab minh hoạ cách phối hợp bằng PostgreSQL trên cùng dòng token.

## Quyết định

1. Trả token còn hạn ở đường đọc nhanh. Nếu cần refresh, mở transaction, đặt `lock_timeout`, rồi đọc dòng theo `run_id` và `shop` bằng `SELECT … FOR UPDATE`. Sau khi lấy khoá, kiểm lại hạn dùng trên dòng mới đọc: nếu request khác đã làm mới, trả cặp hiện tại.
2. Nếu vẫn cần làm mới, gọi upstream trong transaction. Ghi cặp mới với `WHERE token_version = version_đã_đọc` và tăng version trong cùng câu SQL. Nếu không khớp, bỏ kết quả và ghi `stale_write_skipped`.
3. Giữ điều kiện version như hàng rào thứ hai: nó phát hiện ghi chậm từ đường ghi khác có tăng version, kể cả nếu một đường gọi về sau không đi qua row lock.

## Phương án đã cân nhắc

- **Advisory lock:** phải quy ước khoá riêng và mọi đường refresh đều theo quy ước. Row lock gắn với chính dòng cần đọc lại và cập nhật.
- **Redis lock như Lab 4:** thêm hệ thống điều phối. Lease có thể hết khi đang gọi HTTP, nên vẫn cần fencing hoặc điều kiện ghi ở PostgreSQL.
- **Hàng đợi refresh riêng:** có thể giới hạn concurrency và giảm connection bị giữ, nhưng thêm worker, thời gian đợi và cách giao kết quả cho caller. Chưa cần với luồng đồng bộ của lab.

## Hệ quả

- Request cạnh tranh có thể dùng cặp vừa được làm mới mà không gọi upstream thêm trong luồng thành công thông thường. CAS giữ cặp mới nếu một ghi cũ về muộn.
- Giữ giao dịch qua HTTP chiếm connection. `lock_timeout` giới hạn thời gian **chờ lấy khoá**, không giới hạn thời gian **giữ khoá**. Chuỗi có thể giữ khoá lâu hơn: tối đa ba lượt HTTP có timeout riêng `SHOPIFY_TIMEOUT_MS`, cộng backoff 100 + 300 ms và xử lý DB. Caller đợi khoá quá hạn nhận 503. Hai timeout này không phải SLA đầu-cuối.
