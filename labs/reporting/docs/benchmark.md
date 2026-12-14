# Benchmark minh hoạ

Quy mô giả định của T2: 20 shop, 500 snapshot tạo/sửa/huỷ trên 6 giờ event time. Đây không phải tải production hay cam kết thông lượng. T2 kiểm tính đúng, không lấy tổng thời gian Jest (gồm cả lúc khởi động container) làm độ trễ mỗi event.

```sh
npm ci
npm run build
time npx jest --runInBand --runTestsByPath src/reporting.integration.test.ts -t '^T2:'
docker compose up -d --build
bash scripts/compose-smoke.sh
docker stats --no-stream $(docker compose ps -q)
docker compose down -v
```

Khi so hai lần chạy, ghi lại CPU, RAM, phiên bản Docker và cache image. Tách thời gian mở broker khỏi thời gian lag của group về 0; đừng dùng thời gian API trả lời thay cho lúc aggregate đã cập nhật.
