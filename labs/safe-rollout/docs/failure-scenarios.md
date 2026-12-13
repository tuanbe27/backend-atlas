# Kịch bản lỗi và giới hạn đã biết

Chạy local theo README, tạo `RUN` từ `POST /runs`, dùng một `SHOP` từ mảng shops. Mẫu lệnh chọn `API=http://127.0.0.1:3008`.

| Luồng | Thử trên lab | Kết quả mong đợi |
|---|---|---|
| A | Dùng lệnh PUT trong [runbook](rollout-runbook.md) đổi 10→25, gọi `curl -sS --get --data-urlencode "shop=$SHOP" "$API/runs/$RUN/flags/expiring_tokens/evaluate"`, rồi kill | Bucket không đổi; hết cache thì `on=false` |
| B | Trong container API, gọi `curl` nếu có hoặc Node fetch đến cổng 3108, POST `/internal/runs/$RUN/shops/$SHOP/token` mà không gửi chữ ký; đối chiếu cách ký trong `scripts/compose-smoke.sh` | 401 chung; cùng URL trên cổng 3008 trả 404 |
| C | `LAB_MODE=true` ở cả hai process; gửi request đã ký kèm `X-Lab-Fail-Mode: refresh-5xx-once` trên shop expiring có access sắp hết hạn. Chạy `npm test -- -t T6` để tái hiện cả transient và terminal | Retry cùng token rồi 200; `refresh-invalid` trả 409, không retry |
| D | Khởi động API với `LAB_MODE=true LAB_BUG=verify-wrong-header`; bật 100%, gọi run trong [runbook](rollout-runbook.md), sau đó bỏ bug và restart API (không restart fake) | Lỗi xác minh đủ ngưỡng → flag 0%, không chuyển thêm shop; retry-failed cứu shop |

## Giới hạn đã biết

- Cache theo instance; kill switch có độ trễ tối đa `FLAG_CACHE_MS` (mặc định 2.000 ms). Migration đọc DB trực tiếp; yêu cầu đã đi vào bước external trước khi kill không bị huỷ ngược.
- Fake chỉ mô phỏng hành vi trong [tài liệu Shopify đã đối chiếu ngày 14/12/2026](architecture.md#hành-vi-mô-phỏng-theo-shopify), dùng bộ nhớ và TTL minh hoạ. Restart fake làm mất state.
- Giữ row lock khi gọi HTTP chiếm connection pool. Tải lớn cần hàng đợi refresh riêng, giới hạn concurrency và timeout end-to-end. `lock_timeout` giới hạn thời gian **đợi** khoá, không giới hạn thời gian giữ khoá.
- HMAC không chống người có secret hoặc replay trong cửa sổ timestamp; chưa có nonce registry hay xoay vòng secret, cần giới hạn mạng. `TOKEN_ENC_KEY` ở env, không có KMS hoặc xoay khoá.
- Tự rollback chỉ quan sát lỗi xác minh trong đợt hiện tại, không tính lỗi phát sinh ở job sau xác minh.
- Legacy đã vô hiệu sau exchange. Trong `RECOVERY_WINDOW_MS` chỉ có thể replay để lấy lại cặp mới; nếu hết cửa sổ và không còn cặp hợp lệ, cần quy trình re-auth riêng, lab không tự thực hiện.
- Snapshot ghi khi nhận trace; đợt song song có thể phản ánh thao tác đến sau. Không diễn giải timestamp như một thứ tự toàn cục chính xác.
- **Cùng successor khi retry refresh là giả định của fake**, không phải cam kết trong [tài liệu Shopify về refresh và xoay vòng token](https://shopify.dev/docs/apps/build/authentication-authorization/implement-token-exchange#how-refresh-token-rotation-works) đối chiếu ngày 14/12/2026. Nếu hai tiến trình cùng dùng token cũ còn hiệu lực và fake đã phát successor, cả hai nhận lại cùng cặp. Bỏ khoá gây gọi thừa (2 lượt trong [benchmark minh hoạ](benchmark.md)) chứ không làm mất cặp token trong trường hợp này. Shopify thật khuyên refresh mỗi shop một lượt vì một tiến trình có thể giữ token đã bị thay.
- **Kiểm run trước HMAC ở provider.** `validateShop` và `requireRun` chạy trước `validSignature` ([controller](../src/api/provider.controller.ts#L22-L33)); run không tồn tại trả 404 trước xác thực. Người gọi được cổng provider có thể phân biệt run tồn tại hay không. Rủi ro thấp trong lab vì cổng 3108 không được publish ra host. Trong production, xác thực trước khi tra cứu shop/run và trả cùng một phản hồi 401 cho mọi lỗi trước xác thực.
