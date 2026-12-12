# System Design - Câu hỏi phỏng vấn

> 📚 Tham khảo: [System Design Primer](https://github.com/donnemartin/system-design-primer) | [ByteByteGo](https://bytebytego.com) | [roadmap.sh/backend](https://roadmap.sh/backend)

## 1. 🎯 4 Bước trả lời System Design Interview

> Từ [donnemartin/system-design-primer](https://github.com/donnemartin/system-design-primer)

```
┌─────────────────────────────────────────────────────────┐
│  STEP 1: Outline use cases, constraints, assumptions    │
│  ── Hỏi rõ requirements ────────────────────────────    │
│  • Ai sẽ dùng? Bao nhiêu users?                        │
│  • Input/Output là gì?                                  │
│  • Bao nhiêu data? Bao nhiêu requests/sec?              │
│  • Read:Write ratio?                                    │
│  • Availability vs Consistency?                         │
├─────────────────────────────────────────────────────────┤
│  STEP 2: Create high-level design                       │
│  ── Vẽ sơ đồ tổng quan ────────────────────────────    │
│  • Client → LB → App Servers → DB                      │
│  • Xác định main components                             │
│  • Justify decisions                                    │
├─────────────────────────────────────────────────────────┤
│  STEP 3: Design core components                         │
│  ── Chi tiết từng component ────────────────────────    │
│  • API design (endpoints, request/response)             │
│  • Database schema (SQL/NoSQL, indexing)                 │
│  • Algorithms (hashing, sorting, search)                │
├─────────────────────────────────────────────────────────┤
│  STEP 4: Scale the design                               │
│  ── Xử lý bottlenecks ─────────────────────────────    │
│  • Load balancer, CDN                                   │
│  • Caching (Redis, Memcached)                           │
│  • Database sharding/replication                        │
│  • Message queues (async processing)                    │
│  • Monitoring & logging                                 │
└─────────────────────────────────────────────────────────┘
```

---

## 2. 📊 Latency Numbers Every Programmer Should Know

```
┌──────────────────────────────────────────────────────────────┐
│                    LATENCY COMPARISON                         │
├──────────────────────────────────────┬───────────┬───────────┤
│ Operation                            │ Time      │ Note      │
├──────────────────────────────────────┼───────────┼───────────┤
│ L1 cache reference                   │ 0.5 ns    │           │
│ Branch mispredict                    │ 5 ns      │           │
│ L2 cache reference                   │ 7 ns      │ 14x L1   │
│ Mutex lock/unlock                    │ 25 ns     │           │
│ Main memory reference                │ 100 ns    │ 200x L1  │
│ Compress 1KB with Zippy             │ 10 μs     │           │
│ Send 1KB over 1 Gbps network       │ 10 μs     │           │
│ Read 4KB randomly from SSD          │ 150 μs    │           │
│ Read 1MB sequentially from memory   │ 250 μs    │           │
│ Round trip in same datacenter       │ 500 μs    │           │
│ Read 1MB sequentially from SSD      │ 1 ms      │ 4x memory│
│ HDD seek                            │ 10 ms     │           │
│ Read 1MB sequentially from HDD      │ 30 ms     │ 120x mem │
│ Send packet CA → Netherlands → CA   │ 150 ms    │           │
└──────────────────────────────────────┴───────────┴───────────┘

💡 Key takeaways:
• Memory >>> SSD >>> HDD (4x → 120x chênh lệch)
• Network round trip trong datacenter: ~0.5ms
• Cross-continent: ~150ms
• 2,000 datacenter round trips/sec possible
```

### Powers of Two (ước lượng nhanh)

```
2^10 = 1,024      ≈ 1 Thousand   = 1 KB
2^20 = 1,048,576  ≈ 1 Million    = 1 MB
2^30 ≈ 1 Billion  = 1 GB
2^40 ≈ 1 Trillion = 1 TB
```

### Back-of-envelope: Ví dụ tính cho Shopify App

```
Giả sử: 10,000 merchants, mỗi merchant trung bình 100 orders/ngày

Total orders/day = 10,000 × 100 = 1,000,000
Orders/second = 1,000,000 / 86,400 ≈ 12 orders/sec
Peak (10x) ≈ 120 orders/sec

Mỗi order ≈ 2KB → 1M orders × 2KB = 2GB/day raw data
Yearly: ~730GB → cần index optimization + archival strategy
```

---

## 3. REST API vs GraphQL

> 📌 Câu hỏi PV: "So sánh REST API và GraphQL API. Khi nào nên dùng?"

```
┌────────────────┬───────────────────────┬──────────────────────────┐
│ Tiêu chí       │ REST API              │ GraphQL                  │
├────────────────┼───────────────────────┼──────────────────────────┤
│ Endpoint       │ Nhiều (/users, /posts)│ 1 endpoint (/graphql)    │
│ Data fetching  │ Fixed structure       │ Client chọn fields cần   │
│ Over-fetching  │ ✅ Hay xảy ra          │ ❌ Lấy đúng field cần    │
│ Under-fetching │ ✅ Cần nhiều requests  │ ❌ 1 query lấy nhiều data│
│ Caching        │ ✅ Dễ (HTTP cache)     │ ⚠️ Khó hơn (POST-based)  │
│ File upload    │ ✅ Native (multipart)  │ ⚠️ Cần middleware         │
│ Learning curve │ Thấp                  │ Trung bình               │
│ Versioning     │ /v1/users, /v2/users  │ Không cần (evolve schema)│
│ Real-time      │ WebSocket riêng       │ Subscriptions built-in   │
│ Error handling │ HTTP status codes     │ Luôn 200, errors in body │
└────────────────┴───────────────────────┴──────────────────────────┘
```

```
REST — Over-fetching problem:
GET /users/1         → { id, name, email, avatar, bio, settings... }
                       Chỉ cần name + email, nhưng trả hết! 😤

GraphQL — Lấy đúng cần:
query { user(id: 1) { name, email } }  → { name, email }  ✅

REST — Under-fetching (N+1 requests):
GET /users/1          → user info          (request 1)
GET /users/1/posts    → user's posts       (request 2)
GET /users/1/friends  → user's friends     (request 3)

GraphQL — 1 query:
query {
  user(id: 1) {
    name
    posts { title }
    friends { name }
  }
}
```

**Khi nào dùng REST?**
- API public, cần HTTP caching mạnh
- Đội team nhỏ, cần đơn giản
- CRUD đơn giản, resource-based
- File upload/download

**Khi nào dùng GraphQL?**
- Frontend cần linh hoạt (mobile vs web khác data needs)
- Giảm requests (1 query cho complex data)
- **Shopify dùng GraphQL** cho Admin API mới → phải biết

```graphql
# Shopify GraphQL example
query {
  products(first: 10) {
    edges {
      node {
        id
        title
        variants(first: 5) {
          edges {
            node { price, sku }
          }
        }
      }
    }
  }
}
```

---

## 4. Architecture Patterns

### Shopify App High-Level Architecture

```
┌─────────┐     ┌──────────────┐     ┌──────────────┐
│ Merchant │     │   Shopify    │     │   Your App   │
│  Store   │────►│   Platform   │────►│   Backend    │
└─────────┘     │              │     │  (NestJS)    │
                │ • Admin API  │     └──────┬───────┘
                │ • GraphQL    │            │
                │ • Webhooks   │     ┌──────▼───────┐
                │ • Functions  │     │    Redis     │
                └──────────────┘     │   (Cache)    │
                                     └──────┬───────┘
                                            │
                           ┌────────────────┼────────────────┐
                           │                │                │
                    ┌──────▼───┐    ┌───────▼──┐    ┌───────▼──────┐
                    │PostgreSQL│    │   SQS    │    │ EventBridge  │
                    │  (Data)  │    │ (Queues) │    │  (Events)    │
                    └──────────┘    └──────────┘    └──────────────┘
```

### Monolith vs Microservices

```
┌─ MONOLITH ────────────────────┐    ┌─ MICROSERVICES ──────────────┐
│ ┌───────────────────────────┐ │    │                              │
│ │       1 Codebase          │ │    │  ┌─────┐ ┌─────┐ ┌─────┐   │
│ │  Users + Orders + Payment │ │    │  │Users│ │Order│ │Pay  │   │
│ │  + Shipping + Analytics   │ │    │  │SVC  │ │SVC  │ │SVC  │   │
│ └───────────────────────────┘ │    │  └──┬──┘ └──┬──┘ └──┬──┘   │
│ ┌───────────────────────────┐ │    │     │       │       │       │
│ │       1 Database          │ │    │  ┌──▼──┐ ┌──▼──┐ ┌──▼──┐   │
│ └───────────────────────────┘ │    │  │ DB1 │ │ DB2 │ │ DB3 │   │
│                               │    │  └─────┘ └─────┘ └─────┘   │
│ ✅ Đơn giản, dễ deploy       │    │ ✅ Scale độc lập             │
│ ✅ Dễ debug, test             │    │ ✅ Team tự chủ               │
│ ❌ Khó scale riêng phần       │    │ ✅ Tech stack linh hoạt      │
│ ❌ 1 bug → sập toàn bộ       │    │ ❌ Complexity cao            │
│                               │    │ ❌ Network latency           │
│ Dùng khi: Startup, MVP,      │    │ Dùng khi: Scale lớn, team   │
│ team < 5 người                │    │ > 10 người, domain rõ       │
└───────────────────────────────┘    └──────────────────────────────┘
```

---

## 5. Scaling Strategies

```
┌─ VERTICAL SCALING ──┐    ┌─ HORIZONTAL SCALING ──────────────┐
│ Nâng cấp 1 server   │    │ Thêm nhiều servers                │
│ • More CPU          │    │                                    │
│ • More RAM          │    │  LB                                │
│ • Bigger disk       │    │  ├─► Server 1                      │
│                     │    │  ├─► Server 2                      │
│ ⚠️ Có giới hạn      │    │  └─► Server 3                      │
│                     │    │                                    │
│ ✅ Đơn giản         │    │ ✅ Không giới hạn                   │
│ ❌ Single point fail│    │ ❌ Cần stateless app                │
└─────────────────────┘    └────────────────────────────────────┘
```

### Database Scaling

```
1. Read Replicas — tách read/write
   ┌──────┐  write   ┌────────┐  sync   ┌────────┐
   │ App  │ ─────────►│ Master │ ──────► │Replica │ ◄── read
   │      │ ◄─────────│   DB   │         │   DB   │
   └──────┘  read     └────────┘         └────────┘

2. Database Sharding — chia data theo key
   shopId % 3 == 0 → Shard 1
   shopId % 3 == 1 → Shard 2   
   shopId % 3 == 2 → Shard 3

3. Connection Pooling — tái sử dụng connections
   App → PgBouncer (pool 20 connections) → PostgreSQL
```

### Caching Patterns

```
┌─ Cache-Aside (Lazy Loading) ─── Phổ biến nhất ──────────┐
│                                                           │
│  App ──► Cache hit? ──► YES → return cached data          │
│              │                                            │
│              NO                                           │
│              │                                            │
│          Read DB → Store in Cache → return data           │
│                                                           │
│  Write: Update DB → DELETE cache key (invalidate)         │
└───────────────────────────────────────────────────────────┘

┌─ Write-Through ──────────────────────────────────────────┐
│  App → Write Cache → Cache writes to DB (sync)           │
│  Pro: Cache always consistent                             │
│  Con: Write latency tăng                                  │
└───────────────────────────────────────────────────────────┘

┌─ Write-Behind (Write-Back) ──────────────────────────────┐
│  App → Write Cache → Cache writes to DB (async, batched) │
│  Pro: Fast writes                                         │
│  Con: Data loss risk nếu cache crash                      │
└───────────────────────────────────────────────────────────┘
```

---

## 6. CAP Theorem

```
         Consistency
            /\
           /  \
          / CP  \         Network Partition WILL happen
         /       \        → Phải chọn: CP hoặc AP
        /____CA___\
       /\   (❌)  /\      CP: Data đúng, nhưng có thể unavailable
      / AP\     / CP\         MongoDB, PostgreSQL, Redis
     /______\ /______\
  Availability   Partition  AP: Luôn available, eventual consistency
                Tolerance       DynamoDB, Cassandra, CouchDB
```

---

## 7. Common Design Questions

### Design: Webhook Delivery System (Shopify App)

```
┌──────────┐    ┌──────────┐    ┌──────────┐    ┌────────┐
│ Shopify  │───►│  SQS     │───►│ Consumer │───►│  DB    │
│ Webhook  │    │  Queue   │    │ Workers  │    │ Store  │
└──────────┘    └────┬─────┘    └──────────┘    └────────┘
                     │
               ┌─────▼─────┐
               │    DLQ     │ (after 3 retries)
               └────────────┘

Key decisions:
1. Idempotency: check webhook ID trước khi process
2. Retry: exponential backoff (1s → 2s → 4s)
3. DLQ: failed → alert + manual review
4. HMAC: verify signature for security
5. Respond 200 within 5 seconds (Shopify requirement)
```

### Design: Rate Limiter

```
Token Bucket:                     Sliding Window (Redis):
┌─────────────────────────┐      ZADD key timestamp timestamp
│ Bucket (capacity: 10)   │      ZREMRANGEBYSCORE key 0 (now-window)
│ ████████░░  8 tokens    │      ZCARD key → count
│ Refill: 2 tokens/sec    │      if count > limit → 429
│                         │
│ Request → token? → ✅    │      Pro: Chính xác hơn
│ No token → ❌ 429        │      Con: Memory cao hơn
└─────────────────────────┘
```

### Design: URL Shortener

```
User → POST /shorten { url: "https://..." }
     → { shortUrl: "https://short.ly/abc1234" }

Components:
┌─────────┐    ┌──────────┐    ┌──────────┐    ┌────────┐
│ Client  │───►│ API      │───►│  Redis   │───►│ DB     │
│         │    │ Server   │    │ (cache)  │    │        │
└─────────┘    └──────────┘    └──────────┘    └────────┘

Hash: base62(auto_increment_id) → 62^7 = 3.5 trillion URLs
Read: Redis cache (LRU, TTL 24h) → nếu miss → DB
Redirect: 301 (cacheable) vs 302 (analytics-friendly)
```

### Design: Notification System

```
┌──────────┐    ┌──────────────┐    ┌────────────┐
│ Event    │───►│ Notification │───►│ Channels:  │
│ Source   │    │   Service    │    │ • Email    │
│          │    │              │    │ • Push     │
│ order    │    │ • Template   │    │ • SMS      │
│ created  │    │ • User pref  │    │ • Slack    │
│          │    │ • Rate limit │    │ • Webhook  │
└──────────┘    └──────────────┘    └────────────┘

Key: User preferences (opt-in/out), template engine, 
     retry per channel, priority queue (urgent vs batch)
```

---

## 8. Load Balancer

```
Algorithms:
┌──────────────────┬─────────────────────────────────────────┐
│ Algorithm        │ Mô tả                                   │
├──────────────────┼─────────────────────────────────────────┤
│ Round Robin      │ Lần lượt: S1 → S2 → S3 → S1...         │
│ Weighted RR      │ Server mạnh nhận nhiều hơn               │
│ Least Connection │ Gửi đến server ít connection nhất        │
│ IP Hash          │ Cùng IP → cùng server (sticky session)  │
│ Random           │ Random chọn server                       │
└──────────────────┴─────────────────────────────────────────┘

L4 (TCP/UDP): Nhanh, ít tốn tài nguyên. AWS NLB.
L7 (HTTP):    Routing by path/header. AWS ALB.
```

---

## 9. Twelve-Factor App (tóm tắt)

```
 1. Codebase    → 1 repo per service
 2. Dependencies→ Declare rõ ràng (package.json)
 3. Config      → Dùng env vars, KHÔNG hardcode
 4. Backing     → DB, Queue, Cache là attached resources
 5. Build/Run   → Tách biệt build, release, run
 6. Processes   → Stateless processes
 7. Port        → Export service via port binding
 8. Concurrency → Scale out via process model
 9. Disposability→ Fast startup + graceful shutdown
10. Dev/Prod    → Dev = Production environment (Docker)
11. Logs        → Treat as event streams (stdout)
12. Admin       → Run admin tasks as one-off processes
```

---

## 10. 📚 Tài liệu đọc thêm

| Resource | Link | Mô tả |
|----------|------|--------|
| System Design Primer | [GitHub](https://github.com/donnemartin/system-design-primer) | Kho kiến thức lớn nhất |
| ByteByteGo | [Website](https://bytebytego.com) | Hình ảnh trực quan |
| Backend Roadmap | [roadmap.sh](https://roadmap.sh/backend) | Lộ trình học |
| AWS Architecture | [AWS](https://aws.amazon.com/architecture/) | Well-Architected |
