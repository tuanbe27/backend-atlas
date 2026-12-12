# AWS Services - Câu hỏi phỏng vấn

## 1. Amazon S3

### 1.1. S3 Storage Classes & Best Practices

**Giải thích đơn giản:** S3 = "ổ cứng trên cloud" — lưu file, ảnh, video, backup.

```
┌─────────────────────────────────────────────────────────────┐
│                    S3 STORAGE CLASSES                         │
├────────────────────────┬──────────┬──────────┬──────────────┤
│ Class                  │ Giá      │ Lấy data │ Dùng khi     │
├────────────────────────┼──────────┼──────────┼──────────────┤
│ Standard               │ $$$$     │ Ngay     │ Hay truy cập │
│ IA (Infrequent Access) │ $$       │ Ngay     │ Ít truy cập  │
│ One Zone-IA            │ $        │ Ngay     │ Tái tạo được │
│ Glacier Instant        │ $        │ ms       │ Archive nhanh│
│ Glacier Flexible       │ ¢        │ 1-12h    │ Archive      │
│ Glacier Deep Archive   │ ¢¢       │ 12-48h   │ Lưu trữ lâu │
│ Intelligent-Tiering    │ Auto     │ Auto     │ Tự tối ưu    │
└────────────────────────┴──────────┴──────────┴──────────────┘

💡 Lifecycle Policy: tự chuyển class theo thời gian
   Standard → (30 ngày) → IA → (90 ngày) → Glacier → (365 ngày) → Deep Archive
```

```javascript
// Upload với pre-signed URL (client upload trực tiếp → giảm load server)
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

async function generateUploadUrl(fileName, contentType) {
  const command = new PutObjectCommand({
    Bucket: 'my-bucket',
    Key: `uploads/${Date.now()}-${fileName}`,
    ContentType: contentType,
  });
  return getSignedUrl(s3Client, command, { expiresIn: 3600 }); // 1 hour
}

// Download digital product với signed URL
async function generateDownloadUrl(key) {
  const command = new GetObjectCommand({ Bucket: 'my-bucket', Key: key });
  return getSignedUrl(s3Client, command, { expiresIn: 86400 }); // 24 hours
}
```

---

## 2. Amazon SQS

### 2.1. Standard vs FIFO Queue

```
┌─ STANDARD QUEUE ──────────┐    ┌─ FIFO QUEUE ────────────────┐
│                            │    │                              │
│ ✅ Throughput: Unlimited    │    │ ⚠️ Throughput: 300 msg/sec   │
│ ⚠️ Order: Best-effort      │    │ ✅ Order: Guaranteed FIFO    │
│ ⚠️ Duplicates: Possible    │    │ ✅ Duplicates: Exactly-once  │
│                            │    │                              │
│ Dùng: Webhook processing   │    │ Dùng: Order processing      │
│       Email notifications  │    │       Payment transactions   │
│       Log processing       │    │       Inventory updates      │
└────────────────────────────┘    └──────────────────────────────┘
```

```javascript
// Producer - gửi message vào queue
async function sendToQueue(data) {
  await sqsClient.send(new SendMessageCommand({
    QueueUrl: QUEUE_URL,
    MessageBody: JSON.stringify(data),
    MessageGroupId: data.shopId,        // FIFO only - nhóm theo shop
    MessageDeduplicationId: data.orderId, // FIFO only - chống duplicate
  }));
}

// Consumer - long polling (tiết kiệm chi phí)
async function pollMessages() {
  const { Messages } = await sqsClient.send(new ReceiveMessageCommand({
    QueueUrl: QUEUE_URL,
    MaxNumberOfMessages: 10,
    WaitTimeSeconds: 20,      // Long polling: chờ 20s thay vì poll liên tục
    VisibilityTimeout: 60,    // Ẩn message 60s trong khi xử lý
  }));
  
  for (const msg of Messages || []) {
    try {
      await processMessage(JSON.parse(msg.Body));
      // Xử lý xong → xóa khỏi queue
      await sqsClient.send(new DeleteMessageCommand({
        QueueUrl: QUEUE_URL,
        ReceiptHandle: msg.ReceiptHandle,
      }));
    } catch (error) {
      // Fail → message quay lại queue sau VisibilityTimeout
      // Fail N lần → vào DLQ
      console.error('Failed:', error);
    }
  }
}
```

### 2.2. Dead Letter Queue (DLQ)

```
Message fail 3 lần → tự chuyển vào DLQ:

Queue ──fail──► retry 1 ──fail──► retry 2 ──fail──► retry 3 ──► DLQ
                                                                │
                                                          Alert team
                                                          Manual review
```

---

## 3. Amazon EventBridge

### Event-Driven Architecture

**Ví dụ đơn giản:** EventBridge = "bưu điện" — nhận event, route đến đúng service.

```
┌──────────────────────────────────────────────────────────────┐
│                      EventBridge                              │
│                                                               │
│  Sources:                            Targets:                 │
│  ├─ Shopify Webhooks                 ├─ Lambda (process)      │
│  ├─ Your App Events                  ├─ SQS (queue)           │
│  └─ Scheduled (cron)                 ├─ SNS (notify)          │
│                                      └─ Step Functions        │
│                                                               │
│  Rule: IF source = "shopify" AND type = "order.created"       │
│        AND detail.total >= 100                                │
│        THEN → HighValueOrderQueue + NotifySlack               │
└──────────────────────────────────────────────────────────────┘
```

```javascript
// Publish event
await ebClient.send(new PutEventsCommand({
  Entries: [{
    Source: 'shopify.orders',
    DetailType: 'OrderCreated',
    Detail: JSON.stringify({ orderId: '123', total: 150, shopId: 'shop1' }),
    EventBusName: 'my-app-bus',
  }],
}));
```

---

## 4. Amazon DynamoDB

### Key Concepts — dễ hiểu

```
DynamoDB = NoSQL database, serverless, tự scale

🔑 Primary Key:
    ├── Partition Key (PK) - BẮT BUỘC - xác định partition lưu data
    └── Sort Key (SK)      - TÙY CHỌN  - sắp xếp trong partition

📊 Secondary Indexes:
    ├── GSI (Global) - PK + SK MỚI - query theo field khác
    └── LSI (Local)  - cùng PK, SK mới - ít dùng

💡 Single Table Design = lưu nhiều entity trong 1 table:
    PK: SHOP#shop1, SK: PROFILE     → Shop info
    PK: SHOP#shop1, SK: ORDER#001   → Order 1
    PK: SHOP#shop1, SK: ORDER#002   → Order 2
    PK: SHOP#shop1, SK: PRODUCT#abc → Product abc
```

```javascript
// Single table design cho Shopify app
// Lưu: Shop info + Orders + Products trong 1 table
const params = {
  TableName: 'ShopifyApp',
  Item: {
    PK: `SHOP#${shopId}`,
    SK: `ORDER#${orderId}`,
    shopDomain: 'myshop.myshopify.com',
    orderTotal: 99.99,
    createdAt: new Date().toISOString(),
    GSI1PK: `STATUS#pending`,     // GSI để query theo status
    GSI1SK: `DATE#${dateStr}`,
  },
};

// Query: tất cả orders của 1 shop
const orders = await dynamodb.query({
  TableName: 'ShopifyApp',
  KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
  ExpressionAttributeValues: {
    ':pk': `SHOP#${shopId}`,
    ':sk': 'ORDER#',
  },
});
```

---

## 5. CloudWatch

```javascript
// Custom metrics - monitor app performance
await cwClient.send(new PutMetricDataCommand({
  Namespace: 'ShopifyApp',
  MetricData: [{
    MetricName: 'WebhookProcessingTime',
    Value: processingTimeMs,
    Unit: 'Milliseconds',
    Dimensions: [{ Name: 'Topic', Value: 'orders/create' }],
  }],
}));

// Alarm: processing time > 5s → 3 lần liên tiếp → gửi SNS alert
```

---

## 6. Infrastructure as Code

```yaml
# serverless.yml (Serverless Framework)
functions:
  webhookHandler:
    handler: src/handlers/webhook.handler
    events:
      - sqs:
          arn: !GetAtt WebhookQueue.Arn
          batchSize: 10

resources:
  Resources:
    WebhookQueue:
      Type: AWS::SQS::Queue
      Properties:
        VisibilityTimeout: 60
        RedrivePolicy:
          deadLetterTargetArn: !GetAtt DLQ.Arn
          maxReceiveCount: 3
    DLQ:
      Type: AWS::SQS::Queue
```

---

## 7. Câu hỏi phỏng vấn

### "Các dịch vụ AWS bạn đã dùng? Giải thích vai trò từng service."

> Trong Shopify app:
> - **S3**: Lưu trữ file (product images, digital downloads, exports)
> - **SQS**: Queue cho xử lý webhook (orders, products sync)
> - **EventBridge**: Event-driven architecture (route events đến đúng service)
> - **DynamoDB**: Lưu session data, cache, rate limiting counters
> - **CloudWatch**: Monitor app metrics, logs, set up alarms
> - **Lambda** (nếu dùng): Serverless functions cho webhook processing

### "Cold start trong serverless (Lambda) là gì? Cách giảm thiểu?"

```
Cold Start = lần đầu Lambda chạy → phải init container + code + dependencies

Timeline:
┌──────────────┬──────────────┬──────────────┐
│ Download code │ Init runtime │  Your code   │
│   (cold)     │   (cold)     │  (always)    │
│   ~200ms     │   ~300ms     │   ~100ms     │
└──────────────┴──────────────┴──────────────┘
                  Cold start ≈ 500ms-3s (tùy size)
                  Warm start ≈ ~100ms
```

> **Cách giảm cold start:**
> 1. **Provisioned Concurrency**: giữ N instances luôn warm ($$$)
> 2. **Bundle size nhỏ**: tree-shaking, dùng esbuild/webpack
> 3. **Lazy loading**: chỉ import module khi cần
> 4. **Warm-up cron**: ping Lambda mỗi 5 phút (hack nhưng hiệu quả)
> 5. **Chọn runtime nhẹ**: Node.js nhanh hơn Java/C#

### "S3 event notifications?"

> S3 có thể trigger event khi file upload/delete:
> - S3 → Lambda (process image)
> - S3 → SQS (queue for later processing)
> - S3 → SNS (notify team)
> 
> Use case: Merchant upload CSV → S3 event → Lambda → parse + import products

### "SQS vs EventBridge vs SNS — khi nào dùng cái nào?"

| | SQS | SNS | EventBridge |
|---|---|---|---|
| Pattern | Point-to-point | Pub/Sub | Event bus |
| Consumers | 1 consumer | Many subscribers | Many targets |
| Ordering | FIFO available | No | No |
| Filtering | No | Basic | Advanced rules |
| Dùng khi | Task queue, webhook | Notifications, fan-out | Complex routing |
