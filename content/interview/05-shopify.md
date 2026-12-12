# Shopify Ecosystem - Câu hỏi phỏng vấn

## 1. Shopify App Types

| Type | Distribution | Auth | Use Case |
|------|-------------|------|----------|
| **Public App** | App Store | OAuth 2.0 | SaaS cho nhiều merchants |
| Custom App | Specific store | API key | Custom solution |

---

## 2. OAuth Flow

```
Merchant install → Redirect to Shopify OAuth → Approve → Redirect with code → Exchange for access_token
```

```javascript
app.get('/auth/callback', async (req, res) => {
  const { shop, code, hmac } = req.query;
  if (!verifyHmac(req.query)) return res.status(401).send('Failed');
  
  const { access_token } = await axios.post(
    `https://${shop}/admin/oauth/access_token`,
    { client_id: API_KEY, client_secret: API_SECRET, code }
  );
  await storeToken(shop, access_token);
  res.redirect(`https://${shop}/admin/apps/${APP_HANDLE}`);
});
```

---

## 3. REST vs GraphQL API

| Feature | REST | GraphQL |
|---------|------|---------|
| Over-fetching | Có | Không |
| Rate limit | 40 req/sec | 1000 cost points/sec |
| Pagination | Page/Cursor | Cursor-based |

```javascript
// GraphQL (recommended)
const query = `{
  products(first: 10) {
    edges {
      node { id title variants(first: 5) { edges { node { id price } } } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;
```

---

## 4. Webhook Handling

```javascript
app.post('/webhooks/:topic',
  express.raw({ type: 'application/json' }),
  (req, res) => {
    const hmac = req.get('X-Shopify-Hmac-Sha256');
    const hash = crypto.createHmac('sha256', SECRET)
      .update(req.body).digest('base64');
    if (hash !== hmac) return res.status(401).send('Unauthorized');
    
    res.status(200).send('OK'); // Respond within 5 seconds
    processWebhookAsync(req.params.topic, JSON.parse(req.body));
  }
);

// Idempotent processing
async function processWebhookAsync(topic, data) {
  if (await redis.get(`webhook:${data.id}`)) return;
  await redis.set(`webhook:${data.id}`, '1', 'EX', 86400);
  // Process...
}
```

---

## 5. Shopify Functions (Extensions)

Types: Product Discount, Order Discount, Shipping Discount, Cart Validation, etc.

Chạy trên Shopify infrastructure bằng Wasm - apply custom logic tại checkout.

---

## 6. Bundle Architecture

```
Merchant tạo bundle → Backend lưu config (DB) → Shopify Function apply discount
→ Webhook order/create → Sync inventory cho components
```

```javascript
async function syncBundleInventory(order) {
  for (const item of order.line_items) {
    const bundle = await bundleRepo.findByVariantId(item.variant_id);
    if (!bundle) continue;
    for (const comp of bundle.components) {
      await shopify.graphql(`mutation {
        inventoryAdjustQuantities(input: {
          changes: [{ delta: -${item.quantity * comp.quantity},
            inventoryItemId: "${comp.inventoryItemId}",
            locationId: "${locationId}" }]
        }) { inventoryAdjustmentGroup { reason } }
      }`);
    }
  }
}
```

---

## 7. Digital Products

```
Order Paid → Webhook → Generate S3 Signed URL → Email to customer
```

```javascript
const signedUrl = s3.getSignedUrl('getObject', {
  Bucket: 'digital-products',
  Key: asset.s3Key,
  Expires: 86400, // 24h
});
```

---

## 8. Rate Limiting Best Practices

- REST: Leaky bucket 40 req/sec → check `X-Shopify-Shop-Api-Call-Limit` header
- GraphQL: Check `extensions.cost.throttleStatus.currentlyAvailable`
- Use **Bulk Operations** for large data exports (JSONL download)
- Implement retry with exponential backoff on 429 responses
