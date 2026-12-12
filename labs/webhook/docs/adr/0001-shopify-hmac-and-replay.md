# ADR 0001 — Verify HMAC trên raw body (Shopify) và vì sao không tự chống replay bằng chữ ký

- **Trạng thái:** chấp nhận
- **Ngày:** 2026-12-12

## Bối cảnh

Lab 2 mô phỏng webhook của Shopify. Shopify ký **đúng chuỗi raw body** bằng HMAC-SHA256, gửi trong header `X-Shopify-Hmac-Sha256` dưới dạng base64. Header `X-Shopify-Triggered-At` là metadata để đo độ trễ, **không** nằm trong chữ ký.

Stripe dùng mô hình khác: header `Stripe-Signature: t=<timestamp>,v1=<hmac>` và HMAC tính trên `${t}.${rawBody}`.

Ta phải chọn một mô hình để code và giải thích trade-off, không được trộn hai mô hình.

## Quyết định

1. Verify trên `req.rawBody` (Buffer gốc, NestJS `rawBody: true`), **không** trên JSON đã parse/`JSON.stringify` lại.
2. Thử `WEBHOOK_SECRET_CURRENT` trước; nếu không khớp và `WEBHOOK_SECRET_PREVIOUS` có giá trị thì thử tiếp — cho phép xoay vòng secret không downtime.
3. So sánh bằng `crypto.timingSafeEqual`, sau khi kiểm tra `Buffer.byteLength` bằng nhau (nếu lệch, `timingSafeEqual` sẽ throw — không được để 500).
4. **Không** dùng chữ ký để chống replay. Chống trùng dựa vào `X-Shopify-Webhook-Id` (unique) + guard `updated_at` + hash projection.

## Lý do

- Ký raw body buộc phải giữ nguyên byte: chỉ cần đổi khoảng trắng hay thứ tự key là chữ ký sai. Test T1 chứng minh điều này (cùng JSON, bỏ khoảng trắng, giữ chữ ký cũ → `401`).
- Đọc header theo kiểu case-insensitive (`req.get(...)`) vì header HTTP không phân biệt hoa/thường.
- Thử current trước, previous sau là cách xoay vòng "hai secret song song": secret mới phát hành, secret cũ còn nhận trong một cửa sổ.
- Không có timestamp trong chữ ký nghĩa là một request cũ bị bắt lại vẫn verify thành công mãi mãi. Chặn replay phải ở tầng nghiệp vụ.

## Phương án bỏ qua

- **Tự thêm timestamp vào chữ ký kiểu Stripe**: Shopify không ký như vậy, làm thế là bịa giao thức.
- **Verify trên body đã parse**: sai ngay với payload có Unicode/khoảng trắng; cũng không phát hiện được body bị sửa.
- **So sánh chuỗi bằng `===`**: rò rỉ thời gian (timing attack); `timingSafeEqual` là chuẩn.
- **Chỉ dùng 1 secret và deploy đồng thời**: cửa sổ chuyển đổi sẽ từ chối webhook hợp lệ.

## Hệ quả / giới hạn

- Chữ ký hợp lệ **không** đồng nghĩa "sự kiện mới": replay cùng một request vẫn verify OK. Phải dựa vào `webhook_id` unique + guard `updated_at` (xem [failure-scenarios G1](../failure-scenarios.md#g1-hai-thay-đổi-khác-nhau-rơi-cùng-một-mốc-updated_at)).
- So sánh Stripe:

| | Shopify (lab này) | Stripe |
|---|---|---|
| Header | `X-Shopify-Hmac-Sha256` | `Stripe-Signature: t=...,v1=...` |
| Dữ liệu ký | raw body | `${t}.${rawBody}` |
| Timestamp trong chữ ký | không | có |
| Chống replay bằng chữ ký | **không** | có (từ chối `t` quá cũ) |
| Xoay vòng secret | nhiều secret song song (current/previous) | nhiều `v1` trong cùng header |

- Test liên quan: T1 (raw-body + timing-safe) và T2 (secret rotation) trong `src/webhook-pipeline.integration.test.ts`.
