# Redis - Câu hỏi phỏng vấn

> 📚 Tham khảo: [Redis University](https://university.redis.com/) (free courses)

## 1. Redis Data Structures

```
┌─────────────┬───────────────────────────────────────────────────┐
│ Type        │ Use Case                                          │
├─────────────┼───────────────────────────────────────────────────┤
│ String      │ Cache, session, counter, rate limiter              │
│ Hash        │ User profile, product details (field-level access) │
│ List        │ Message queue, recent activity, timeline           │
│ Set         │ Tags, unique visitors, mutual friends              │
│ Sorted Set  │ Leaderboard, ranking, priority queue               │
│ Stream      │ Event log, real-time data pipeline                 │
│ HyperLogLog │ Unique count estimation (1M+ items, 12KB memory)  │
│ Bitmap      │ Feature flags, daily active users tracking         │
└─────────────┴───────────────────────────────────────────────────┘
```

```javascript
const Redis = require('ioredis');
const redis = new Redis();

// String - caching
await redis.setex('product:123', 300, JSON.stringify(product)); // TTL 300s
const cached = JSON.parse(await redis.get('product:123'));

// Hash - user sessions (field-level access, no need to parse JSON)
await redis.hset('session:abc', { userId: '1', role: 'admin', shopId: 'shop1' });
const role = await redis.hget('session:abc', 'role'); // 'admin'

// Sorted Set - leaderboard
await redis.zadd('leaderboard', 100, 'user1', 250, 'user2', 180, 'user3');
const top3 = await redis.zrevrange('leaderboard', 0, 2, 'WITHSCORES');
// ['user2', '250', 'user3', '180', 'user1', '100']

// Set - unique tracking
await redis.sadd('visitors:2026-03-23', 'user1', 'user2', 'user1');
const uniqueCount = await redis.scard('visitors:2026-03-23'); // 2

// List - recent orders (capped list)
await redis.lpush('recent:shop1', JSON.stringify(order));
await redis.ltrim('recent:shop1', 0, 99); // Keep last 100
```

---

## 2. Caching Patterns với Redis

### Cache-Aside (Lazy Loading)

```javascript
async function getProduct(id) {
  // 1. Check cache
  const cached = await redis.get(`product:${id}`);
  if (cached) return JSON.parse(cached);

  // 2. Miss → read DB
  const product = await db.products.findById(id);
  
  // 3. Write to cache
  if (product) {
    await redis.setex(`product:${id}`, 300, JSON.stringify(product));
  }
  return product;
}

// Invalidate on update
async function updateProduct(id, data) {
  await db.products.update(id, data);
  await redis.del(`product:${id}`); // Invalidate cache
}
```

### Rate Limiter (Sliding Window)

```javascript
async function rateLimiter(shopId, limit = 100, windowSec = 60) {
  const key = `ratelimit:${shopId}`;
  const now = Date.now();
  const windowStart = now - windowSec * 1000;

  const pipe = redis.pipeline();
  pipe.zremrangebyscore(key, 0, windowStart);   // Remove old entries
  pipe.zadd(key, now, `${now}`);                // Add current request
  pipe.zcard(key);                               // Count requests
  pipe.expire(key, windowSec);                   // Set TTL
  const results = await pipe.exec();

  const requestCount = results[2][1];
  return requestCount <= limit; // true = allowed
}
```

### Distributed Lock

```javascript
async function acquireLock(key, ttlMs = 5000) {
  const lockKey = `lock:${key}`;
  const token = crypto.randomUUID();
  
  const acquired = await redis.set(lockKey, token, 'PX', ttlMs, 'NX');
  if (!acquired) return null;
  
  return {
    token,
    release: async () => {
      // Only release if we still own the lock (Lua script for atomicity)
      const script = `
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("del", KEYS[1])
        else return 0 end
      `;
      await redis.eval(script, 1, lockKey, token);
    }
  };
}

// Usage: prevent duplicate webhook processing
const lock = await acquireLock(`webhook:${webhookId}`);
if (!lock) return; // Already being processed
try { await processWebhook(data); }
finally { await lock.release(); }
```

---

## 3. Redis vs Memcached

| Feature | Redis | Memcached |
|---------|-------|-----------|
| Data types | Rich (Hash, Set, List...) | String only |
| Persistence | RDB + AOF | None |
| Pub/Sub | ✅ | ❌ |
| Lua scripting | ✅ | ❌ |
| Cluster | ✅ | Client-side |
| Memory | Slightly more | Less overhead |

**Khi nào dùng Redis:** Hầu hết mọi trường hợp (richer features)
**Khi nào dùng Memcached:** Simple caching, multi-threaded performance

---

## 4. Câu hỏi phỏng vấn

### "Cache stampede (thundering herd) là gì? Cách xử lý?"

> Khi cache expire, nhiều requests đồng thời hit DB → DB overload.
> **Solutions:**
> - **Mutex lock**: chỉ 1 request rebuild cache, còn lại chờ
> - **Probabilistic early expiration**: random refresh trước khi expire
> - **Never expire + background refresh**: cache không bao giờ expire, background job refresh

### "Redis persistence: RDB vs AOF?"

> - **RDB** (snapshot): fork process, dump data định kỳ. Pro: fast restart. Con: data loss giữa snapshots.
> - **AOF** (append-only file): log mọi write operation. Pro: minimal data loss. Con: file lớn, slower restart.
> - **Best practice**: Dùng cả hai (RDB cho backup, AOF cho durability).

### "Pub/Sub vs Streams?"

> - **Pub/Sub**: fire-and-forget, no persistence, no consumer groups
> - **Streams**: persistent, consumer groups, message acknowledgment (giống Kafka lite)
