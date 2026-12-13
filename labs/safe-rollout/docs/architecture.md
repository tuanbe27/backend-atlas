# Kiến trúc lab

```mermaid
flowchart LR
  O[Operator local] --> A[API công khai của lab :3008]
  S[Service nội bộ] -->|HMAC| P[Provider nội bộ :3108]
  A -->|flags, audit, migration| D[(PostgreSQL 16)]
  P -->|row lock, token_version| D
  A -->|exchange và verify| F[Fake Shopify :3009]
  P -->|refresh| F
  D -->|LISTEN/NOTIFY| E[SSE và trace recorder]
```

- **A:** bucket `sha256(flag + ":" + shop).readUInt32BE(0) % 10000`. Cache đọc theo instance; write + audit trong cùng transaction.
- **B:** HMAC trên timestamp, method, path và raw body. Provider kiểm tên shop và tìm run trước khi xác thực HMAC; chỉ giải mã token khi chữ ký hợp lệ và trạng thái cho phép. HTTP 409 cần xác thực lại; lỗi tạm trả 503.
- **C:** đọc nhanh trước; nếu sắp hết hạn, khoá dòng và đọc lại; nếu vẫn cần thì gọi refresh rồi ghi với version. Trace ghi tên bước, không ghi thông tin xác thực.
- **D:** job đọc flag trực tiếp từ DB trước từng shop. Exchange vô hiệu legacy ở fake, nhưng giữ ciphertext để replay. Chỉ xác minh thành công mới đặt lịch purge. Rollback cập nhật flag và audit nguyên tử, chặn shop tiếp theo; repair độc lập với flag. Mỗi run được điều phối bằng advisory lock cho migration.
- **E:** fake theo `run_id`, giới hạn run/cặp đang giữ, không gọi mạng Shopify. Hook tồn kho token chỉ dùng IPC trong process test với `LAB_MODE=true`; endpoint stats không trả secret.

## Hành vi mô phỏng theo Shopify

Đối chiếu ngày **14/12/2026** (giờ Việt Nam): [migration expiring offline token](https://shopify.dev/docs/apps/build/authentication-authorization/migrate-to-expiring-offline-access-tokens), [access tokens](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens), [token exchange và refresh](https://shopify.dev/docs/apps/build/authentication-authorization/implement-token-exchange). Lab mô phỏng đổi legacy, phát lại cùng request đổi trong cửa sổ cấu hình, refresh xoay vòng, mất hiệu lực token refresh cũ sau lần dùng cặp mới, và phân biệt lỗi tạm với 401 terminal. Fake có thể khác Shopify; TTL và ngưỡng mặc định của lab là số minh hoạ, không phải cam kết của Shopify. Không mô phỏng OAuth, ID token, dashboard hay Admin GraphQL thật.

Cụ thể, cửa sổ replay mà Shopify mô tả là 7 ngày; cấu hình mặc định của lab là 60 giây. Shopify có thể gia hạn **access token** khi replay migration hợp lệ, không gia hạn **refresh token**, và dừng recovery khi cặp đã được refresh/thay thế. Fake chỉ phát lại cặp trong cửa sổ đã cấu hình và không mô phỏng gia hạn expiry; test kiểm cửa sổ replay và 401/400 bằng thời gian ngắn. Shopify cũng mô tả một giới hạn grace period cho refresh; fake rút gọn thành hết hạn hoặc dùng successor lần đầu.

**Giả định của lab khi retry refresh:** Nếu refresh token cũ còn dùng được và đã có successor hợp lệ, fake trả lại **đúng cặp successor** (nhánh `replay` trong [fake Shopify](../src/fake-shopify/main.ts#L162-L169)). Đây không phải hành vi đã xác nhận trong [tài liệu Shopify về refresh và xoay vòng token](https://shopify.dev/docs/apps/build/authentication-authorization/implement-token-exchange#how-refresh-token-rotation-works), đối chiếu ngày 14/12/2026. Khi hai tiến trình cùng dùng token cũ còn hiệu lực, bỏ khoá gây gọi thừa nhưng không làm mất cặp token trong fake vì cả hai nhận cùng successor; [benchmark minh hoạ](benchmark.md) ghi 2 lượt refresh khi bỏ khoá. Shopify thật khuyên chỉ refresh một lượt tại một thời điểm cho mỗi shop, vì một tiến trình có thể giữ token đã bị thay.
