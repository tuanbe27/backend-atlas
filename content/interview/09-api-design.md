# API Design - Câu hỏi phỏng vấn

## 1. RESTful API Best Practices

### Naming conventions
```
GET    /api/v1/products          → List products
GET    /api/v1/products/:id      → Get product
POST   /api/v1/products          → Create product
PUT    /api/v1/products/:id      → Update (full)
PATCH  /api/v1/products/:id      → Update (partial)
DELETE /api/v1/products/:id      → Delete product

# Nested resources
GET    /api/v1/shops/:shopId/orders
POST   /api/v1/shops/:shopId/orders

# Filtering, Sorting, Pagination
GET    /api/v1/products?status=active&sort=-createdAt&page=1&limit=20
```

### Status Codes
| Code | Meaning | When |
|------|---------|------|
| 200 | OK | Successful GET, PUT, PATCH |
| 201 | Created | Successful POST |
| 204 | No Content | Successful DELETE |
| 400 | Bad Request | Validation error |
| 401 | Unauthorized | Missing/invalid auth |
| 403 | Forbidden | No permission |
| 404 | Not Found | Resource not found |
| 409 | Conflict | Duplicate resource |
| 422 | Unprocessable | Semantic error |
| 429 | Too Many Requests | Rate limited |
| 500 | Internal Error | Server error |

### Response Format
```json
{
  "success": true,
  "data": { "id": "1", "name": "Product" },
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 150,
    "totalPages": 8
  }
}

// Error response
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid input",
    "details": [
      { "field": "email", "message": "Email is required" }
    ]
  }
}
```

---

## 2. GraphQL

### Schema Design
```graphql
type Query {
  product(id: ID!): Product
  products(filter: ProductFilter, pagination: PaginationInput): ProductConnection!
}

type Mutation {
  createProduct(input: CreateProductInput!): Product!
  updateProduct(id: ID!, input: UpdateProductInput!): Product!
}

type Product {
  id: ID!
  title: String!
  variants: [Variant!]!
  shop: Shop!
}

input ProductFilter {
  status: ProductStatus
  minPrice: Float
}
```

### N+1 Problem & DataLoader
```javascript
// ❌ N+1 Problem
// 1 query products + N queries for each product's shop

// ✅ DataLoader batching
const shopLoader = new DataLoader(async (shopIds) => {
  const shops = await Shop.find({ _id: { $in: shopIds } });
  return shopIds.map(id => shops.find(s => s.id === id));
});

// Resolver
const resolvers = {
  Product: {
    shop: (product) => shopLoader.load(product.shopId),
  },
};
```

---

## 3. Webhook Design

### Best Practices
1. **HMAC signature** verification
2. **Respond 200 immediately** (< 5 seconds)
3. **Process async** (queue-based)
4. **Idempotency** (deduplicate by webhook ID)
5. **Retry logic** with exponential backoff
6. **DLQ** for permanently failed webhooks

---

## 4. API Versioning Strategies

| Strategy | Example | Pros | Cons |
|----------|---------|------|------|
| URL Path | `/api/v1/products` | Clear, easy | URL change |
| Header | `Accept: application/vnd.api.v1+json` | Clean URLs | Hidden |
| Query Param | `/api/products?version=1` | Easy | Ugly URLs |

---

## 5. Authentication & Authorization

```javascript
// JWT Flow
// 1. Login → generate access + refresh tokens
const accessToken = jwt.sign({ userId, role }, SECRET, { expiresIn: '15m' });
const refreshToken = jwt.sign({ userId }, REFRESH_SECRET, { expiresIn: '7d' });

// 2. Middleware verify
function auth(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  try {
    req.user = jwt.verify(token, SECRET);
    next();
  } catch { res.status(401).json({ error: 'Unauthorized' }); }
}

// 3. Role-based authorization
function authorize(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden' });
    next();
  };
}

app.delete('/users/:id', auth, authorize('admin'), deleteUser);
```
