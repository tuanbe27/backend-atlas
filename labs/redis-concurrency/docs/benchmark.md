# Benchmark stampede

**Chỉ minh hoạ. Không suy ra năng lực production.** Phép đo dùng `pg_sleep` để tạo chi phí DB và chỉ phát một burst với cache trống.

- GitHub Codespace Linux: 2 vCPU, AMD EPYC 7763, 7.942 MiB RAM. Node chạy tải: 24.22.2; Docker Engine 29.9.2-2.
- Một API chạy bằng Compose cùng Postgres 16 và Redis 7. Giữ limits của Compose (0,5 CPU cho mỗi service), `LAB_MODE=true`, `SLOW_QUERY_MS=500`; các tham số khác mặc định.
- Autocannon 8.0.0: 50 kết nối, mỗi kết nối tối đa một request đang xử lý, tổng 50 lượt GET cùng một shop trong một run mới cho mỗi chế độ. Cả hai lượt đều trả đủ 50 HTTP 200, không timeout.
- Latency từ callback `response`, sắp xếp và chọn phần tử thứ `ceil(p × 50)`. Counter đọc từ HTTP `/runs/:runId/metrics` của đúng run. Hai lượt đo cùng phiên Codespace, 13/12/2026.

| Chế độ | Request 200 | p50 (ms) | p95 (ms) | db_queries | cache_miss | rebuild_wait |
|---|---:|---:|---:|---:|---:|---:|
| naive | 50 | 1181.56 | 1639.73 | 50 | 50 | 0 |
| lock | 50 | 741.30 | 802.52 | 1 | 50 | 49 |

Ở chế độ lock, cả 50 request ban đầu có thể miss, nhưng 49 request chờ kết quả của lần rebuild duy nhất. Latency còn phụ thuộc lịch CPU, pool kết nối và overhead của Compose; không coi đây là SLA. Latency đo được bao gồm cả chi phí ghi bộ đếm `run_metrics` vào Postgres, kể cả khi đọc trúng cache.

## Chạy lại

Từ root repo, khởi động Compose với `LAB_MODE=true SLOW_QUERY_MS=500`. Cài `autocannon@8.0.0` vào một thư mục tạm bằng `npm install --prefix "$BENCH_DIR" autocannon@8.0.0`, không cần thay dependency của lab. Với mỗi mode, tạo run mới bằng `POST /runs`, rồi dùng đường dẫn `/runs/$RUN/shops/bench-shop/summary?mode=$MODE`. Tuỳ chọn autocannon tương đương: `-c 50 -p 1 -a 50 -t 12`. Để lấy p95 theo đúng cách trên thay vì percentile mặc định của CLI, thu `ms` từ callback:

```js
const samples = [];
const request = autocannon({ url, connections: 50, pipelining: 1, amount: 50, timeout: 12 });
request.on('response', (_client, status, _bytes, ms) => { if (status === 200) samples.push(ms); });
await new Promise((resolve, reject) => { request.once('done', resolve); request.once('error', reject); });
samples.sort((a, b) => a - b);
console.log(samples[Math.ceil(samples.length * .5) - 1], samples[Math.ceil(samples.length * .95) - 1]);
```

Đọc `GET /runs/$RUN/metrics` sau khi lượt tải kết thúc.
