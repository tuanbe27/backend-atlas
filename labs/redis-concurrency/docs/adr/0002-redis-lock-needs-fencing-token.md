# ADR 0002: Lock Redis cần fencing token ở Postgres

**Quyết định:** SET NX PX giảm va chạm, không phải bảo chứng loại trừ tuyệt đối. GC pause, độ trễ mạng hoặc Redis failover có thể làm owner cũ tiếp tục xử lý sau khi lease mất. Unlock chỉ được xoá giá trị đúng owner và fence. Mọi write inventory còn bị chặn ngay trong SQL bằng `last_fence < f`.

Cấp token trước khi thử giành lease. Request thua bỏ token, nên dãy có lỗ: token chỉ cần tăng dần, không cần liên tiếp. Yêu cầu lấy token trước không đồng nghĩa thứ tự cấp token là thứ tự lấy lease: nếu request cũ giành được lease muộn hơn, Postgres có thể từ chối nó, không làm dữ liệu lùi. Cấp sau khi giành lease có thể vô tình cấp token mới hơn cho owner đã mất lease nếu bước cấp bị trì hoãn; muốn làm vậy phải gộp cấp token và lease trong một phép nguyên tử hoặc ràng buộc vào ownership.

Không dùng Redlock: nhiều Redis node tăng độ phức tạp, không thay kiểm tra fence tại nơi ghi, và phiếu chỉ mô phỏng một Redis. Fencing chỉ ràng buộc nơi kiểm token; API bên ngoài không được bảo vệ tự động.
