# Kịch bản kiểm thử

Chỉ dùng trên máy thử. Đặt LAB_MODE=true khi khởi động Compose; mặc định route nội bộ không đăng ký và biến fault bị bỏ qua, có cảnh báo. Gửi POST /__lab/runs/:id/faults với JSON một trường fault. Với topic-retention-ms:N phải dùng POST /runs chứa trường fault ngay khi tạo hoặc đặt LAB_FAULT trước lúc tạo (không thay topic đang hoạt động).

| Kịch bản | Cách tạo | Dấu hiệu cần thấy |
|---|---|---|
| T1 | consumer-crash-after-db, gửi hai bản cùng eventId | process thoát 71, DB đã tiến nhưng Kafka chưa commit; sau khởi động chỉ một đơn |
| T2 | 500 event, seed 240621 | tổng từ snapshot cuối từng đơn bằng kết quả đọc report |
| T3–4 | cập nhật đơn ở phút 69, đơn khác ở phút 70, rồi sửa đơn cũ | chỉ lần sau chốt tạo revision mới; vẫn đọc được bản cũ |
| T5 | export-crash-after-write | process thoát 72, cùng batch_id được xác nhận lại |
| T6 | skip-messages:5 | phát hiện gap, backfill đọc lại cả bản trùng, tổng không tăng đôi |
| T7 | topic-retention-ms:2000 và skip-messages:1 | dừng consumer sau khi v3 vào pending, đợi low thực sự vượt offset rồi khởi động lại, ghi gap_unrecoverable và đánh dấu báo cáo thiếu |
| T8 | gửi 1,3,2 và một bản cũ | v3 đợi v2, v2 cũ không được ghi đè |
| T9 | drop_chunks với ngưỡng giữa hai ngày | raw cũ đã dọn, replay không đếm lại |
| T10 | tắt LAB_MODE, vượt giới hạn, ép run hết TTL | kiểm log, trace, trạng thái, xoá topic và group |

## Giới hạn đã biết

- BigQuery là schema Postgres mô phỏng, không phải kiểm thử tích hợp BigQuery.
- Bucket theo UTC, không theo múi giờ từng shop. Không chuyển đổi tiền tệ.
- Một broker, một worker chính và một exporter. Khoá theo run ưu tiên minh bạch, không tối ưu thông lượng.
- ALLOWED_LATENESS dài làm chậm chốt; ngắn tăng số lần điều chỉnh. Revision trung gian có thể được gom nếu chưa đến lần xuất kế tiếp.
- Backfill bị giới hạn bởi retention Kafka. Cần một nguồn khác nếu dữ liệu đã bị xoá. Không suy ra đơn chưa từng được quan sát nếu không có dấu vết hay version sau. Khi thiếu cả created, giờ bị ảnh hưởng chỉ là ước lượng theo event quan sát được.
- Producer phải tuân thủ chuỗi hợp đồng Lab 5, không đổi shop giữa các phiên bản. Không có DLT cho bản tin ngoài hợp đồng hoặc hỗ trợ nhiều schema.
- Trong test, giữ nguyên các khoá chống trùng khi dọn raw; ngoài test, TTL dọn cả run. Không triển khai hệ thống này ra Internet.
