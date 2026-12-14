# Nguồn bản ghi Lab 6

Năm file JSON là bản sao nguyên byte của artifact [trace-fixtures-reporting](https://github.com/tuanbe27/backend-atlas/actions/runs/49177888853/artifacts/16702313052) thuộc [lượt CI của PR #23](https://github.com/tuanbe27/backend-atlas/actions/runs/49177888853), commit `4ec7debbcef6bf46e945784a01149e211f9dd1b6`. Trong CI, Jest chạy trực tiếp Testcontainers, API, consumer và exporter. Không sửa snapshot, thời điểm hoặc ID; mỗi lần chạy lại sinh dữ liệu riêng.

| File | Ca ghi | Số bước | SHA-256 |
|---|---|---:|---|
| `rp-dedup.json` | T1 | 6 | `56982b103f4b76e94af288368cf932beb6fcd82ce19d92ba6179ef727689ce3e` |
| `rp-late.json` | T4 (gồm đoạn T3) | 16 | `d338321045ef6a6859f68dbb287aef74f90ad347d533750a59fbd3a734bf0ed7` |
| `rp-export-replay.json` | T5 | 11 | `f15bcd182e81290366eff5f7afe88ccc43b29003b0e66785243369a9dd23b00e` |
| `rp-gap-backfill.json` | T6 | 28 | `f2c2058ffce4b2ca5256dde0bcd018af311e6964cf137449502c44935a2228bc` |
| `rp-out-of-order.json` | T8 | 14 | `14c0a0dc17d927a61a7441f633dc4596f683a2a34877ff3a97cf7ed7b1b3a533` |

Chụp sau khi nhận thông báo từng sự kiện. Trạng thái DB hoặc Kafka có thể đã đi xa hơn sự kiện, và Kafka được đọc sau DB. Raw chỉ ghi số dòng. T4 bao gồm cả đoạn cập nhật khi chưa chốt (T3 rút gọn), rồi mới đóng sổ và sửa doanh thu. T5 là tải lại batch đã ghi trước khi process dừng. Trong T6, group backfill dùng gán partition trực tiếp nên danh sách member có thể rỗng ngay khi offset đã được ghi.

So khớp bằng `sha256sum labs/reporting/trace-fixtures/*.json`. Lượt CI trên commit thêm fixture sẽ ghi runId và timestamp khác; dùng đúng artifact nguồn khi đối chiếu byte.
