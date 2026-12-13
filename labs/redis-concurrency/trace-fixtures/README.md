# Recorded integration traces

- Nguồn: artifact `trace-fixtures-redis-concurrency` của [CI run 49138900441](https://github.com/tuanbe27/backend-atlas/actions/runs/49138900441), trên `main` tại `15d45c9`.
- Sáu JSON giữ nguyên byte từ artifact. **Không sửa tay fixture.**
- Từ thư mục lab, dùng Node 24 và Docker: `npm ci && npm run trace:export`.
- Export mặc định ghi vào `trace-fixtures/`; kiểm tra diff và ghi nguồn nếu quyết định commit.
- Snapshot Postgres và Redis được đọc sau khi nhận event, không phải tại thời điểm phát.
