# Behavioral Interview - Câu hỏi hành vi

## Phương pháp STAR

Mỗi câu trả lời theo format:
- **S**ituation: Mô tả hoàn cảnh
- **T**ask: Nhiệm vụ cần giải quyết
- **A**ction: Hành động cụ thể đã làm
- **R**esult: Kết quả đạt được

---

## 1. Câu hỏi về Technical Challenges

### "Tell me about a difficult bug you solved"

**Gợi ý trả lời (customize theo kinh nghiệm):**

> **S:** Hệ thống đồng bộ đơn hàng (order) từ Shopify về để phục vụ hỗ trợ khách hàng nhận rất nhiều webhook `orders/updated` bắn liên tiếp/trùng lặp cho cùng một đơn hàng, gây tải thừa lên queue và database.
> **T:** Giảm tải xử lý thừa nhưng vẫn đảm bảo dữ liệu đơn hàng phục vụ hỗ trợ khách hàng luôn chính xác, không bỏ sót cập nhật quan trọng.
> **A:** Chỉ lọc và lưu các trường thông tin thực sự cần thiết cho nghiệp vụ hỗ trợ khách hàng thay vì xử lý toàn bộ payload lớn; kết hợp idempotency key theo webhook ID và so sánh trạng thái/hash các trường quan tâm trước khi ghi — nếu thông tin cần dùng không thay đổi thì bỏ qua (skip) luôn.
> **R:** Loại bỏ phần lớn lượt xử lý thừa và trùng lặp, giảm rõ rệt áp lực lên worker/DB mà vẫn giữ dữ liệu đồng bộ ổn định.

### "Describe a system you designed from scratch"

> **S:** Cần xây dựng pipeline đồng bộ (crawl + webhook) dữ liệu đơn hàng từ nhiều store Shopify về một hệ thống tập trung phục vụ đội ngũ hỗ trợ khách hàng.
> **T:** Thiết kế luồng ingest chịu được tải cao, lọc gọn dữ liệu cần thiết, không bị nghẽn khi có nhiều webhook cập nhật liên tiếp và đảm bảo dễ truy vấn.
> **A:** Tách luồng nhận webhook trả `200 OK` nhanh sang queue (SQS/BullMQ), worker chỉ trích xuất các trường cần thiết, kiểm tra diff để bỏ qua event không làm thay đổi dữ liệu quan tâm, và có cơ chế retry + DLQ cho các job lỗi.
> **R:** Hệ thống chạy ổn định cho hàng nghìn store, giảm đáng kể dung lượng lưu trữ và chi phí xử lý thừa.

---

## 2. Câu hỏi về Teamwork

### "How do you handle disagreements with team members?"

> Tôi tập trung vào data và facts thay vì opinions. Ví dụ khi team debate về dùng REST hay GraphQL cho Shopify app, tôi tạo comparison document với pros/cons cụ thể, benchmark performance, và để team vote. Kết quả: team chọn GraphQL vì cost point system phù hợp hơn.

### "How do you mentor junior developers?"

> Tôi pair programming 2-3 buổi/tuần, code review kỹ với explanation, và tạo internal documentation. Ví dụ: viết guide "How to build Shopify webhook handler" cho team mới.

---

## 3. Câu hỏi về Project Management

### "How do you handle tight deadlines?"

> Tôi ưu tiên theo MoSCoW method:
> - **Must have**: Core features, security
> - **Should have**: Optimization, monitoring
> - **Could have**: Nice UX improvements
> - **Won't have**: Future scope
>
> Communicate sớm nếu scope quá lớn, đề xuất phasing.

### "Tell me about a project that failed or had issues"

> **S:** Migration từ SQLite sang PostgreSQL cho Shopify app gây P3018 error.
> **T:** Fix migration và ensure zero data loss.
> **A:** Backup data, clean migration history, re-baseline schema với PostgreSQL compatible SQL, test trên staging trước.
> **R:** Migration thành công sau 2 ngày, documented process cho future migrations.

---

## 4. Câu hỏi về Growth & Leadership

### "How do you keep up with technology?"

> - Follow Shopify Changelog & Dev docs weekly
> - Read engineering blogs (Shopify Engineering, AWS Blog)
> - Side projects thử tech mới (Shopify Functions, AI integration)
> - Peer discussion và knowledge sharing trong team

### "What's your biggest strength/weakness?"

> **Strength:** Deep understanding of event-driven architecture, ability to debug complex distributed systems.
> **Weakness:** Sometimes over-engineer solutions. Tôi đang cải thiện bằng cách start simple (MVP) rồi iterate.

---

## 5. Questions to ask the interviewer

1. "What does the tech stack look like? Any plans to migrate or adopt new technologies?"
2. "How does the team handle code reviews and knowledge sharing?"
3. "What does a typical sprint/release cycle look like?"
4. "What are the biggest technical challenges the team is facing?"
5. "How do you measure success for this role in the first 90 days?"
