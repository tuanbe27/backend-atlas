# Express.js - Câu hỏi phỏng vấn

## 1. Express Core

### 1.1. Middleware chain hoạt động thế nào?

**Trả lời:**

```javascript
// Middleware là functions có access đến req, res, next
// Chạy theo thứ tự khai báo

const express = require('express');
const app = express();

// 1. Application-level middleware
app.use((req, res, next) => {
  console.log('Time:', Date.now());
  next(); // PHẢI gọi next() nếu không response
});

// 2. Route-specific middleware
const auth = (req, res, next) => {
  const token = req.headers.authorization;
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    req.user = jwt.verify(token, SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
};

app.get('/profile', auth, (req, res) => {
  res.json(req.user);
});

// 3. Router-level middleware
const router = express.Router();
router.use(auth); // Áp dụng cho tất cả routes trong router
router.get('/orders', getOrders);
router.post('/orders', createOrder);
app.use('/api', router);

// 4. Error-handling middleware (4 params)
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(err.status || 500).json({
    error: err.message || 'Internal Server Error'
  });
});
```

---

### 1.2. Express vs NestJS - Khi nào dùng cái nào?

**Trả lời:**

| Feature | Express | NestJS |
|---------|---------|--------|
| Architecture | Minimal, unopinionated | Opinionated, modular |
| TypeScript | Manual setup | Built-in |
| DI | Không có | Built-in IoC container |
| Structure | Tự do | Module/Controller/Service |
| Learning curve | Thấp | Trung bình-Cao |
| Testing | Manual mock setup | Testing module built-in |
| Microservices | Tự implement | Built-in support |
| Best for | Small APIs, Shopify apps | Large enterprise apps |

**Khi nào dùng Express:**
- Shopify app nhỏ-vừa
- Prototype nhanh
- Team quen Express

**Khi nào dùng NestJS:**
- Project lớn, nhiều module
- Cần microservices architecture
- Team mới, cần convention rõ ràng

---

### 1.3. Security Best Practices trong Express

**Trả lời:**

```javascript
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cors = require('cors');
const mongoSanitize = require('express-mongo-sanitize');

// 1. Helmet - security headers
app.use(helmet());

// 2. CORS configuration
app.use(cors({
  origin: ['https://myshop.myshopify.com'],
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  credentials: true,
}));

// 3. Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per window
  standardHeaders: true,
});
app.use('/api', limiter);

// 4. Input sanitization
app.use(mongoSanitize()); // Prevent NoSQL injection
app.use(express.json({ limit: '10kb' })); // Limit body size

// 5. HMAC verification (Shopify webhooks)
function verifyShopifyWebhook(req, res, next) {
  const hmac = req.get('X-Shopify-Hmac-Sha256');
  const hash = crypto
    .createHmac('sha256', SHOPIFY_SECRET)
    .update(req.rawBody)
    .digest('base64');
  
  if (hash !== hmac) {
    return res.status(401).json({ error: 'Invalid signature' });
  }
  next();
}

// 6. Parameter pollution prevention
const hpp = require('hpp');
app.use(hpp());
```

---

### 1.4. Routing Patterns nâng cao

**Trả lời:**

```javascript
// Versioned API
const v1Router = express.Router();
const v2Router = express.Router();

v1Router.get('/products', getProductsV1);
v2Router.get('/products', getProductsV2);

app.use('/api/v1', v1Router);
app.use('/api/v2', v2Router);

// Nested routes
const shopRouter = express.Router();
const productRouter = express.Router({ mergeParams: true });

shopRouter.use('/:shopId/products', productRouter);
productRouter.get('/', (req, res) => {
  const { shopId } = req.params; // Access parent params
  // ...
});

app.use('/shops', shopRouter);

// Route handlers chaining
app.route('/products/:id')
  .get(getProduct)
  .put(auth, updateProduct)
  .delete(auth, adminOnly, deleteProduct);
```
