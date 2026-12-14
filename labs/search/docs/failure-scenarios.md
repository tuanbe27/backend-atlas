# Kịch bản lỗi

Đổi lệnh khởi động thành `LAB_MODE=true docker compose -p atlas-search up -d --build --wait` **chỉ trong lab**. Route bên dưới mặc định trả 404. Mỗi run lưu một hook; gửi hook mới thay hook cũ, kích hoạt một lần.

```sh
curl -s "localhost:3007/__lab/runs/$id/faults" -H 'content-type: application/json' \
  -d '{"fault":"bulk-item-fail:p1:1"}'
```

| Lỗi | Cách quan sát |
|---|---|
| `bulk-item-fail:p1:1` | Chèn trường lạ, strict mapping thật từ chối một lần. Theo dõi `bulk_partial_failure`, `indexer_retry` rồi commit. |
| `poison:p1` | Trường sai lặp đến MAX_ATTEMPTS (mặc định 3). Kiểm DLT và gửi p1 version cao hơn. |
| `indexer-crash-after-bulk` | SIGKILL ngay trước commit. PID mới đọc lại; xung đột version bằng nhau thành `duplicate_skipped`. |
| v3 trước v2 | `stale_skipped`; tìm bằng SKU vẫn thấy v3. |
| Xóa v5 rồi cập nhật v4 | T4 đợi bản đối chứng dùng xoá cứng sống lại; tombstone v5 vẫn chặn v4. |

## Giới hạn đã biết

- Một ES node, shard đơn, không replica, ILM hoặc rollover. Heap 512 MiB, dữ liệu ES trên tmpfs 384 MiB, không có phục hồi sau mất node. Image ELv2, không đồng nghĩa mã nguồn Apache. Không TLS, chỉ trên mạng thử nghiệm đóng.
- Chỉ xử lý dấu, không tách từ ghép tiếng Việt. Boost không bảo đảm thứ tự cho mọi phân bố từ.
- Reindex một lần v1 → v2, cần Kafka còn từ offset 0. Dữ liệu hỏng bị đưa vào DLT không tự hồi phục; hook làm hỏng thao tác ghi, không sửa sự kiện Kafka. Khi replay không bật hook, sự kiện hợp lệ có thể được ghi thành công.
- Một API, một producer nội bộ. Không hỗ trợ ghi thẳng bằng producer ngoài, nhiều replica API hoặc rebalance. Worker chạy theo đợt; nếu API chết giữa chừng thì lượt publish sau mới kéo phần tồn. Hai group không đồng bộ nếu có nguồn ghi ngoài hàng rào của API.
- Tối đa 4 run, 2.000 event mỗi run, TTL 30 phút, quét mỗi 15 giây. SSE không lưu lịch sử; snapshot nhiều hệ thống không nhất quán tại một thời điểm.
- Nguồn và ngày đối chiếu hành vi hệ thống: [ADR 0001](adr/0001-search.md).
