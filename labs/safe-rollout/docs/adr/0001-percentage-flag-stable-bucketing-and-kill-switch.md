# ADR 0001 — Bucket cố định, nút dừng có TTL

Dùng SHA-256 của flag và shop để chọn bucket, so với ngưỡng theo phần trăm. Random theo request phá tính nhất quán và không giữ cohort cũ khi tăng tỷ lệ. Ghi thay đổi và audit trong cùng transaction. Cache per-instance tiết kiệm DB với độ trễ tối đa `FLAG_CACHE_MS`; job migration không dùng cache. Khi tên flag đổi, cohort đổi theo, nên không đổi tên giữa đợt.
