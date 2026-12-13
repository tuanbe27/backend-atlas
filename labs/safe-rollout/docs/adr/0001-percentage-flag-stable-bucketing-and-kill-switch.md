# ADR 0001 — Bucket cố định, kill switch có TTL

- **Trạng thái:** Chấp nhận

## Bối cảnh

Một đợt canary cần giữ nhóm shop đã bật khi tăng tỷ lệ. Hai instance phải đánh giá cùng một shop theo cùng quy tắc. Nếu có lỗi, operator phải dừng được rollout mà không cần deploy lại.

## Quyết định

1. Băm chuỗi `name:shop` bằng SHA-256, đọc **4 byte đầu theo thứ tự big-endian** bằng `readUInt32BE(0)`, lấy modulo 10.000. Shop bật khi `!killed && bucket < percent * 100`.
2. Ghi cấu hình flag và dòng audit trong cùng transaction. Evaluator giữ cache **theo instance**, phân theo run và tên flag. Entry có tuổi tối đa `FLAG_CACHE_MS` (mặc định 2.000 ms), tính từ lúc bắt đầu đọc DB. Instance nhận lệnh PUT xoá entry của nó sau commit.
3. Migration bỏ qua cache và đọc trực tiếp cờ trong DB trước mỗi shop. Nếu flag bị kill hoặc tỷ lệ bằng 0, batch dừng trước shop kế tiếp.

## Phương án đã cân nhắc

- **`Math.random()` mỗi request:** cùng shop có thể bật rồi tắt giữa hai lần đọc. Tăng tỷ lệ không đảm bảo giữ nhóm đã bật.
- **Chỉ băm shop:** ổn định nhưng mọi flag sẽ dùng chung cohort ở cùng tỷ lệ. Đưa tên flag vào đầu vào cho phép mỗi flag chia nhóm riêng.
- **Bỏ cache ở mọi evaluator:** cấu hình mới có hiệu lực nhanh hơn nhưng mỗi lượt evaluate phải nạp lại flag từ DB. Chỉ migration cần đọc mới ở mỗi shop để giảm độ trễ khi dừng.

## Hệ quả

- Khi giữ nguyên tên flag và chưa kill, tăng tỷ lệ chỉ nới ngưỡng trên cùng bucket. Tỷ lệ quan sát có thể khác cấu hình nếu mẫu nhỏ. Đổi tên flag băm lại cohort, nên không đổi tên giữa đợt.
- Instance khác có thể còn dùng cấu hình cũ đến hết TTL. Đây là tuổi cache, không phải thời hạn cho request đang chạy. Đọc trực tiếp trước mỗi shop không huỷ ngược lệnh exchange đã gửi.
