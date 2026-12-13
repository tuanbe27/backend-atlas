# Recorded integration traces

- Các JSON do integration test ghi từ event Redis và snapshot PostgreSQL của cùng run.
- Từ thư mục lab, dùng Node 24 và Docker: `npm ci && npm run trace:export`.
- `npm test` không ghi file nếu không đặt `TRACE_EXPORT_DIR`.
- Snapshot được đọc sau khi nhận event, không phải trạng thái atomic tại thời điểm phát.
- **Không sửa tay fixture.** Chạy lại test và ghi nguồn Codespace hoặc URL CI trong commit.
