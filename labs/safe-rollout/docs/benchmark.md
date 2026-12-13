# Benchmark minh hoạ — provider khi một shop cần refresh

Đo trong GitHub Codespace, 2 vCPU AMD EPYC 7763, RAM 7,8 GiB, Node 24.22.2, Docker 29.9.2-2, Postgres 16 Alpine, autocannon 9.0.0. Mỗi lượt dùng run mới; migrate một shop rồi đặt `access_expires_at` lùi 1 giây trong Postgres để tạo đợt hết hạn. Hai process API, 15 kết nối/request đồng thời mỗi process, tổng 30 request đã ký. p50/p95 tính trên các HTTP 200, từ event `response` của autocannon. Codespace có thêm tác vụ kiểm chứng đang chạy, không dùng kết quả để kết luận biến thể nào nhanh hơn trong production.

| Biến thể | 200/tổng | p50 (ms) | p95 (ms) | Refresh fake nhận |
|---|---:|---:|---:|---:|
| Single-flight | 30/30 | 1228,53 | 1383,58 | 1 |
| Bỏ `FOR UPDATE` (chỉ bản sao benchmark, vẫn có CAS) | 29/30 | 819,72 | 884,65 | 2 |

CAS vẫn bảo vệ bản ghi khi tắt khoá, nhưng không ngăn gọi upstream thừa. So sánh số lượt refresh và tỷ lệ thành công, không đánh đổi tính đúng lấy chênh lệch latency của một đợt ngắn.

```bash
# Từ thư mục lab, trên máy có Docker; package benchmark cài ngoài repo.
BENCH_TOOLS="$(mktemp -d)"
npm install --prefix "$BENCH_TOOLS" autocannon@9.0.0
export AUTOCANNON_MODULE="$BENCH_TOOLS/node_modules/autocannon"
npm ci && npm run build
node scripts/benchmark.cjs
```

Để đối chứng, chạy cùng lệnh trong bản sao riêng chỉ bỏ `FOR UPDATE` ở `readToken`, giữ nguyên CAS; không commit thay đổi.
