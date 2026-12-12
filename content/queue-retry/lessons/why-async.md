---
title: Vì sao đưa công việc ra khỏi request?
question: Vì sao đưa công việc ra khỏi request?
prediction:
  question: "Một endpoint vừa phải xử lý việc nặng (ghi nhiều bảng, gửi email) vừa phải trả lời client ngay. Nếu cứ làm tuần tự ngay trong request thì điều gì xảy ra khi tải tăng?"
  options:
    - "Client nhận kết quả nhanh hơn vì không phải chờ việc nặng"
    - "Client phải chờ lâu, API dễ nghẽn và đầy connection khi tải tăng"
    - "Không ảnh hưởng gì vì server tự xử lý song song"
  answer: "Client phải chờ lâu, API dễ nghẽn và đầy connection khi tải tăng"
relatedTests:
  - labs/queue-retry/src/order-flow.integration.test.ts
---

# Vì sao đưa công việc ra khỏi request?

## Vấn đề

Nhiều endpoint không chỉ "đọc rồi trả về" mà còn làm việc phụ: ghi nhiều bảng, gọi dịch vụ ngoài (email, webhook), tính toán lâu. Nếu ta chạy hết những việc đó ngay trong request, client phải chờ cho tới khi việc cuối cùng xong mới nhận được response.

Khi tải thấp thì khó thấy; khi tải tăng, mỗi request giữ connection lâu hơn, nên cùng một lúc có nhiều connection bị chiếm, CPU/DB bị kéo theo. API trở nên chậm với **mọi** người dùng, kể cả những request nhẹ.

## Dự đoán

Trước khi xem phần dưới, hãy chọn kết quả mà bạn nghĩ sẽ xảy ra khi làm việc nặng ngay trong request (đáp án nằm ở cuối bài).

## Chạy từng bước

Mở kịch bản `why-async.scenario.json` để thấy hai luồng được đặt cạnh nhau:

1. **Đồng bộ chậm** — client gọi API, API làm việc nặng rồi mới trả lời. Client bị chặn chờ toàn bộ thời gian xử lý.
2. **Tách việc sang queue** — API chỉ ghi nhận yêu cầu, đẩy job vào queue và trả `202 Accepted` ngay.
3. **Worker xử lý** — một tiến trình khác (worker) lấy job từ queue, ghi DB và hoàn tất ngoài luồng request.

Trong lab thật (`labs/queue-retry`), đây chính là:

- `POST /runs/:runId/orders` — API upsert order + đẩy job vào BullMQ, trả `{ jobId, correlationId }` nhanh.
- Worker nhận job, ghi `order_effects` và cập nhật `orders.status='done'` trong một transaction.

## Gây lỗi

Thử tưởng tượng worker bị dừng giữa chừng. Nếu việc nằm trong request, client đang chờ sẽ thấy timeout hoặc lỗi ngay. Còn khi đã tách sang queue, client **đã** nhận `202` từ trước; job chỉ nằm chờ trong queue (backlog) và được xử lý tiếp khi worker bật lại.

Đây là lý do "đưa việc ra khỏi request" không chỉ để nhanh hơn, mà còn để **cô lập** phần xử lý nền: nó có thể chậm, có thể thử lại, có thể chết — mà không làm hỏng trải nghiệm nhận phản hồi tức thì của client.

## Cách sửa

Nguyên tắc cốt lõi: **request chỉ quyết định và ghi nhận ý định, không thực thi công việc nặng.**

- API nhận request → validate → ghi trạng thái ban đầu (`queued`) → đẩy job vào queue → trả `202`.
- Worker (chạy riêng) nhận job → xử lý → cập nhật trạng thái cuối (`done`).
- Client theo dõi kết quả qua polling hoặc SSE thay vì giữ connection chờ.

## Trade-off

| Được | Mất |
|---|---|
| API phản hồi nhanh, ổn định hơn khi tải cao | Kết quả không còn "ngay lập tức" — phải theo dõi trạng thái |
| Việc nặng có thể retry, backoff, xếp hàng | Cần thêm hạ tầng queue + worker |
| Cô lập lỗi của việc nền khỏi request | Cần xử lý idempotency (job có thể chạy nhiều lần) |

## Câu hỏi phỏng vấn

**Hỏi:** Vì sao nên trả `202 Accepted` thay vì chờ xử lý xong rồi mới trả `200`?
**Trả lời ngắn:** Vì trả `202` tách việc thực thi khỏi chu kỳ request, giữ API phản hồi nhanh và không chiếm connection cho việc nền. Kết quả cuối được cập nhật bất đồng bộ và client theo dõi qua trạng thái.
**Ví dụ trong lab:** gọi `POST /runs/:runId/orders` rồi `GET /runs/:runId` hoặc `/runs/:runId/events` để thấy order chuyển `queued → done`.
**Đào sâu:** Đổi lại thành xử lý đồng bộ thì khi worker/DB chậm, connection của client bị giữ lâu; khi tải tăng, connection pool cạn → cả API nghẽn.

## Code/test liên quan

- Worker xử lý thành công: `labs/queue-retry/src/worker/worker.ts`.
- Luồng enqueue của API: `labs/queue-retry/src/shared/order-flow.ts`.
- Integration test (Testcontainers): `labs/queue-retry/src/order-flow.integration.test.ts`.

> Ghi chú: mọi con số trong bài là **minh hoạ**, không phải benchmark thật.
