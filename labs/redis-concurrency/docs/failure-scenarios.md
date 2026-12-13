# Kịch bản

Dùng Compose localhost. Muốn thử crash/pause, khởi động API với `LAB_MODE=true`. Các lệnh dùng `curl`, `jq` và bash.

```bash
BASE=http://127.0.0.1:3003
RUN=$(curl -fsS -X POST "$BASE/runs" | jq -r .runId)
ROOT="$BASE/runs/$RUN"
SHOP="$ROOT/shops/demo-shop"
curl -Ns "$ROOT/events" # chạy ở terminal riêng; dừng bằng Ctrl-C
```

## A. Cache và invalidation

```bash
curl -fsS "$SHOP/summary"
curl -fsS "$SHOP/summary"
curl -fsS -X POST "$SHOP/orders" -H 'Content-Type: application/json' -d '{"totalCents":1200}'
curl -fsS "$SHOP/summary"
curl -fsS "$ROOT/metrics"
```

Nguồn lần lượt DB, cache, rồi DB. Lần đọc cuối có thêm một order; `invalidated=1`. Dữ liệu cũ không được cập nhật trực tiếp trong Redis.

## B. Stampede

```bash
for mode in naive lock; do
  RUN=$(curl -fsS -X POST "$BASE/runs" | jq -r .runId)
  ROOT="$BASE/runs/$RUN"
  for i in {1..50}; do curl -fsS "$ROOT/shops/demo-shop/summary?mode=$mode" >/dev/null & done
  wait
  curl -fsS "$ROOT/metrics"
done
```

Naive tạo nhiều truy vấn khi các request thực sự cùng miss. Lock cho một DB rebuild khi lease còn sống đủ lâu. Trên run mới, gọi `curl -i -H 'X-Lab-Fail-Mode: crash-rebuild' "$SHOP/summary"`: chủ giữ lease trả 500, các waiter có thể rebuild sau khi nó hết hạn; waiter quá hạn trả 503 + Retry-After. T5 đồng bộ thời điểm các request để kiểm tra đúng nhánh.

## C. Lease và fencing

```bash
curl -sS -X POST -H 'X-Lab-Fail-Mode: pause-past-ttl' "$SHOP/sync" &
first=$!
sleep 1.15 # lease mặc định 1000ms; T7 chờ key thực sự hết hạn thay vì ngủ cứng
curl -sS -X POST "$SHOP/sync"
wait "$first"
curl -fsS "$ROOT/metrics"
```

B ghi được, A bị từ chối với `rejected_stale_fence`; chỉ một lần tăng inventory. Gọi đồng thời khi lease chưa hết hạn: bên thua trả 409 `lock_busy`. T7b thử nhả bằng owner cũ khi lease mới còn sống để kiểm chứng không xoá nhầm.

## D. Token bucket

```bash
for i in {1..50}; do curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$SHOP/admin-calls" & done
wait
curl -i -sS -X POST "$SHOP/admin-calls"
curl -fsS "$ROOT/metrics"
```

Burst đủ lớn nhận cả 200 và 429; mỗi 429 có Retry-After làm tròn lên. Đợi refill sẽ có token mới, không vượt capacity. Lệnh chỉ giả lập trong process.

## Giới hạn đã biết

- Bộ đếm là công cụ quan sát của lab. Ngay cả request đọc trúng cache cũng cập nhật `run_metrics` trong Postgres; các request đồng thời phải chờ nhau khi cập nhật cùng một dòng của run. Production nên dùng bộ đếm metrics trong process hoặc `INCR` trên Redis. `db_queries` chỉ đếm truy vấn tổng hợp đơn hàng, không đếm các lệnh ghi bộ đếm.
- Cache-aside còn race: một reader có thể đọc bản cũ trước commit rồi SET sau khi writer đã DEL. TTL là giới hạn cuối cho giá trị cũ.
- DEL sau commit có thể lỗi. Order vẫn đã ghi thành công; cache cũ tồn tại đến TTL. Production cần chính sách retry/invalidation đáng tin cậy.
- Lease hết hạn trước khi rebuild xong có thể cho phép nhiều rebuild. Lab không gia hạn lease hay dùng stale-while-revalidate; cấu hình mặc định giả định DB trả về trước lease.
- Redis một node có thể mất lock/counter khi failover. Fencing chỉ bảo vệ nơi ghi có kiểm token (ở đây là Postgres), không bảo vệ Admin API hay hệ thống bên ngoài. Nếu counter Redis mất, Postgres có thể tiếp tục từ chối ghi cho tới khi token mới vượt watermark đã lưu.
- Token bucket dùng đồng hồ của một Redis, không mô phỏng Shopify GraphQL cost-based. Cấu hình 40 token và 2 token/giây chỉ minh hoạ.
- Với `maxmemory` + `noeviction`, Redis đầy trả lỗi ghi. Lab không bảo đảm hoạt động nếu Redis hoặc Postgres mất kết nối.
- SSE pub/sub dành cho replay trực tiếp, không replay event đã lỡ khi reconnect. Fixture là snapshot đọc sau event, không phải transaction snapshot tại thời điểm phát.
