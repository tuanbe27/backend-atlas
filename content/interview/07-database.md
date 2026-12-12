# Database - Câu hỏi phỏng vấn (MongoDB & PostgreSQL)

## 1. MongoDB vs PostgreSQL — Khi nào dùng?

> 📌 Câu hỏi thực tế từ PV: "So sánh PostgreSQL và MongoDB. Khi nào nên dùng?"

```
┌────────────────────────────────────────────────────────────────┐
│                 MongoDB vs PostgreSQL                           │
├────────────────┬────────────────────┬──────────────────────────┤
│ Tiêu chí       │ MongoDB            │ PostgreSQL               │
├────────────────┼────────────────────┼──────────────────────────┤
│ Data model     │ Document (JSON)    │ Relational (Table/Row)   │
│ Schema         │ Flexible, dynamic  │ Strict, cần migration    │
│ Scaling        │ Horizontal (shard) │ Vertical (+ read replica)│
│ Joins          │ $lookup (chậm)     │ Full JOIN (mạnh)         │
│ Transactions   │ Multi-doc (4.0+)   │ Full ACID (native)       │
│ Query          │ MQL (JSON style)   │ SQL (tiêu chuẩn)        │
│ Full-text      │ Text index (basic) │ tsvector (mạnh)          │
│ JSON support   │ Native (BSON)      │ JSONB (indexed)          │
├────────────────┼────────────────────┼──────────────────────────┤
│ Dùng khi       │ Schema hay thay đổi│ Quan hệ phức tạp        │
│                │ Nested/hierarchical│ Tài chính, giao dịch     │
│                │ Prototyping nhanh  │ Reporting, analytics     │
│                │ IoT, logs, catalog │ E-commerce, ERP          │
└────────────────┴────────────────────┴──────────────────────────┘
```

**Trong Shopify App:** Thường dùng **PostgreSQL** (Prisma) cho core data (shops, orders, users) + **MongoDB** cho flexible data (product metadata, analytics logs).

---

## 2. MongoDB

### 2.1. Aggregation Pipeline

```javascript
// Tính doanh thu theo tháng cho mỗi shop
db.orders.aggregate([
  // Stage 1: Lọc — chỉ lấy đơn đã thanh toán trong năm 2026
  { $match: { status: 'paid', createdAt: { $gte: ISODate('2026-01-01') } } },
  
  // Stage 2: Nhóm — gom theo shop + tháng
  { $group: {
      _id: { shop: '$shopId', month: { $month: '$createdAt' } },
      totalRevenue: { $sum: '$totalPrice' },
      orderCount: { $sum: 1 },
      avgOrderValue: { $avg: '$totalPrice' },
  }},
  
  // Stage 3: Sắp xếp
  { $sort: { '_id.month': 1 } },
  
  // Stage 4: Định dạng output
  { $project: {
      _id: 0,
      shop: '$_id.shop',
      month: '$_id.month',
      totalRevenue: { $round: ['$totalRevenue', 2] },
      orderCount: 1,
      avgOrderValue: { $round: ['$avgOrderValue', 2] },
  }},
]);
```

### 2.2. Indexing Strategy

```javascript
// 1. Compound index — field hay query cùng nhau
db.orders.createIndex({ shopId: 1, createdAt: -1 });
// Query: db.orders.find({ shopId: 'shop1' }).sort({ createdAt: -1 })

// 2. Text index — full-text search
db.products.createIndex({ title: 'text', description: 'text' });
// db.products.find({ $text: { $search: 'áo khoác mùa đông' } })

// 3. TTL index — tự xóa documents hết hạn
db.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// 4. Partial index — chỉ index documents thỏa điều kiện
db.users.createIndex(
  { email: 1 },
  { partialFilterExpression: { status: 'active' } }
);

// 5. Kiểm tra performance
db.orders.find({ shopId: 'shop1' }).explain('executionStats');
// Xem: totalDocsExamined vs nReturned
// Nếu examined >> returned → CẦN INDEX!
```

### 2.3. Schema Design Patterns

```javascript
// 1. Embedded (1-to-few) — data truy cập cùng nhau
{
  _id: ObjectId(),
  name: 'Product A',
  variants: [                    // ← embed trong product
    { sku: 'A-S', price: 29.99, size: 'S' },
    { sku: 'A-M', price: 29.99, size: 'M' },
  ]
}

// 2. Referenced (1-to-many) — lifecycle độc lập
{ _id: ObjectId(), shopId: ObjectId('...'), items: [ObjectId('item1')] }

// 3. Bucket pattern — time-series data (tiết kiệm storage)
{
  shopId: 'shop1',
  date: '2026-03-24',
  metrics: [
    { hour: 0, pageViews: 120, orders: 5 },
    { hour: 1, pageViews: 80, orders: 2 },
  ]
}

// 4. Outlier pattern — xử lý documents "khác thường"
// Shop bình thường: 100 orders → embed
// Shop lớn: 100,000 orders → reference + overflow document
```

---

## 3. PostgreSQL

### 3.1. ACID Properties — giải thích dễ hiểu

```
A — Atomicity:    Tất cả hoặc không gì cả
                  Chuyển tiền: trừ A + cộng B phải cùng thành công/thất bại

C — Consistency:  Data luôn hợp lệ
                  balance >= 0, email unique, foreign key exists

I — Isolation:    Transactions không ảnh hưởng lẫn nhau
                  2 người cùng mua hàng → stock giảm đúng

D — Durability:   Đã commit = không mất
                  Server sập → data vẫn còn sau khi restart
```

### 3.2. Isolation Levels

| Level | Dirty Read | Non-repeatable | Phantom | Dùng khi |
|-------|-----------|----------------|---------|----------|
| Read Uncommitted | ✅ có | ✅ có | ✅ có | Gần như không dùng |
| **Read Committed** | ❌ | ✅ có | ✅ có | **Default PostgreSQL** |
| Repeatable Read | ❌ | ❌ | ✅ có | Financial reports |
| Serializable | ❌ | ❌ | ❌ | Banking, critical ops |

```
Giải thích:
- Dirty Read:       Đọc data chưa commit (đang thay đổi dở)
- Non-repeatable:   Đọc 2 lần ra kết quả khác (ai đó update ở giữa)
- Phantom Read:     Đọc 2 lần ra SỐ LƯỢNG row khác (ai đó insert ở giữa)
```

```sql
-- Ví dụ: chuyển tiền an toàn
BEGIN;
  SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
  
  SELECT balance FROM accounts WHERE id = 1;  -- 1000
  UPDATE accounts SET balance = balance - 100 WHERE id = 1;
  UPDATE accounts SET balance = balance + 100 WHERE id = 2;
COMMIT;
```

### 3.3. Query Optimization

```sql
-- 1. EXPLAIN ANALYZE — xem query plan
EXPLAIN ANALYZE SELECT * FROM orders 
WHERE shop_id = 'shop1' AND created_at > '2026-01-01'
ORDER BY created_at DESC LIMIT 20;
-- Kiểm tra: Seq Scan (BAD) vs Index Scan (GOOD)

-- 2. Index types
CREATE INDEX idx_orders_shop_date ON orders(shop_id, created_at DESC);
CREATE INDEX idx_products_search ON products USING gin(to_tsvector('english', title));
CREATE INDEX CONCURRENTLY idx_name ON table(column); -- Non-blocking!

-- 3. Partial index — chỉ index rows cần thiết
CREATE INDEX idx_active_users ON users(email) WHERE status = 'active';

-- 4. N+1 fix — JOIN thay vì query từng row
SELECT o.*, json_agg(oi.*) as items
FROM orders o
LEFT JOIN order_items oi ON oi.order_id = o.id
WHERE o.shop_id = 'shop1'
GROUP BY o.id;
```

### 3.4. Migrations & Connection Pooling

```javascript
// Prisma migration (dùng trong Shopify apps)
model Shop {
  id        String   @id @default(uuid())
  domain    String   @unique
  token     String
  plan      String   @default("free")
  createdAt DateTime @default(now())
  orders    Order[]
}

// Commands
// npx prisma migrate dev --name add_plan_field
// npx prisma migrate deploy  (production - không interactive)

// Connection Pooling — QUAN TRỌNG cho production
const { Pool } = require('pg');
const pool = new Pool({
  max: 20,                    // max connections
  idleTimeoutMillis: 30000,   // đóng connection idle 30s
  connectionTimeoutMillis: 2000,
});
// PgBouncer cho production (external connection pooler)
```

---

## 4. Search tiếng Việt

> 📌 Câu hỏi PV: "Cách search tiếng Việt trong PostgreSQL và MongoDB?"

### PostgreSQL — Full-text search tiếng Việt

```sql
-- Vấn đề: tsvector mặc định không hỗ trợ tiếng Việt (loại dấu)
-- Giải pháp 1: unaccent extension
CREATE EXTENSION unaccent;

-- Tạo text search configuration
CREATE TEXT SEARCH CONFIGURATION vietnamese (COPY = simple);
ALTER TEXT SEARCH CONFIGURATION vietnamese
  ALTER MAPPING FOR word WITH unaccent, simple;

-- Index
CREATE INDEX idx_product_name ON products 
  USING gin(to_tsvector('vietnamese', name));

-- Search (bỏ dấu khi search)
SELECT * FROM products 
WHERE to_tsvector('vietnamese', name) @@ plainto_tsquery('vietnamese', 'ao khoac');
-- Tìm được: "Áo khoác mùa đông"

-- Giải pháp 2: ILIKE + unaccent (đơn giản hơn)
SELECT * FROM products 
WHERE unaccent(name) ILIKE unaccent('%ao khoac%');

-- Giải pháp 3: Trigram (pg_trgm) — tìm gần đúng (fuzzy search)
CREATE EXTENSION pg_trgm;
CREATE INDEX idx_name_trgm ON products USING gin(name gin_trgm_ops);
SELECT * FROM products WHERE name % 'áo khác'; -- fuzzy match
```

### MongoDB — Text search tiếng Việt

```javascript
// Text index hỗ trợ nhiều ngôn ngữ nhưng tiếng Việt hạn chế
db.products.createIndex(
  { name: 'text', description: 'text' },
  { default_language: 'none' } // tắt stemming cho tiếng Việt
);

// Search cơ bản
db.products.find({ $text: { $search: 'áo khoác' } });

// Giải pháp tốt hơn: Atlas Search (Lucene-based)
// Hoặc: Elasticsearch / Algolia cho production search
```

---

## 5. Câu hỏi phỏng vấn bổ sung

### "Giải thích N+1 Query Problem"

```
N+1 = 1 query lấy list + N query lấy chi tiết TỪNG item

// ❌ N+1 Problem (101 queries)
const shops = await Shop.findAll();                // 1 query
for (const shop of shops) {
  shop.orders = await Order.findAll({ shopId: shop.id }); // N queries
}

// ✅ Fix: Eager loading / JOIN
const shops = await Shop.findAll({
  include: [{ model: Order }], // 1 JOIN query
});
```

### "Khi nào dùng NoSQL vs SQL?"

> **SQL (PostgreSQL):** Khi data có quan hệ rõ ràng (user → orders → items), cần transaction ACID, reporting phức tạp.
> **NoSQL (MongoDB):** Khi schema thay đổi liên tục, data nested/hierarchical, cần horizontal scaling, prototype nhanh.
> **Cả hai:** PostgreSQL cho core data + MongoDB cho analytics/logs.

### "Database indexing hoạt động thế nào?"

> Index giống **mục lục sách** — thay vì đọc từng trang (Full Scan), tra mục lục → đến đúng trang.
> - **B-tree** (default): Range queries, sorting, equality
> - **Hash**: Chỉ equality (=), nhanh hơn B-tree cho exact match
> - **GIN**: Full-text search, JSONB, array
> - **GiST**: Spatial data, nearest neighbor
> 
> ⚠️ Trade-off: Index nhanh cho READ nhưng chậm WRITE (phải update index).

### "Explain Deadlock và cách phòng tránh?"

> **Deadlock** = 2 transactions chờ nhau vĩnh viễn:
> - T1: lock row A, chờ lock row B
> - T2: lock row B, chờ lock row A
> → Cả hai chờ nhau mãi!
>
> **Phòng tránh:**
> 1. Lock theo thứ tự nhất quán (luôn lock A trước B)
> 2. Giữ transaction ngắn gọn
> 3. Dùng SELECT ... FOR UPDATE NOWAIT (fail nhanh thay vì chờ)
