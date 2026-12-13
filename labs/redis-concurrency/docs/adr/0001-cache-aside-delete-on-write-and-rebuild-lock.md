# ADR 0001: Xoá cache sau commit và khoá lúc rebuild

**Quyết định:** Postgres là nguồn sự thật. Sau commit, xoá summary thay vì đẩy bản tổng hợp được tính ở writer. Writer không phải đọc lại cả tóm tắt và không ghi đè cache với một snapshot dễ lỗi thời dưới concurrent writes. DEL thất bại vẫn có thể để lại bản cũ đến TTL; không coi DB và Redis là một transaction.

TTL gồm TTL gốc cộng jitter 0–20% để giãn nhịp hết hạn nhiều key. Chỉ jitter không ngăn được burst trên một key đang hot. Với một key, kiểm cache lại và chiếm lease SET NX PX trong cùng phép Redis; chỉ người thắng rebuild, waiter chờ cache, thử lại nếu lease chết. Compare-and-delete tránh xoá lease mới khi owner cũ tỉnh lại.

Stale-while-revalidate cho latency tốt hơn mà đọc cũ có chủ đích và phức tạp hơn khi first miss. Lab chọn chờ có hạn và trả 503 nếu không có giá trị; khi truy vấn quá lease vẫn có rủi ro nhiều lần rebuild. Production phải chọn lease/timing đo theo tải thật.
