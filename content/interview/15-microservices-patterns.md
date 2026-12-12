# Microservices Patterns - Câu hỏi phỏng vấn

> 🔥 Chủ đề hot cho Senior - focus vào patterns giải quyết distributed system problems

## 1. Core Patterns Overview

```
┌──────────────────────────────────────────────────────────────┐
│                MICROSERVICES PATTERNS MAP                      │
├──────────────────────────────────────────────────────────────┤
│                                                               │
│  Communication          Data                  Resilience      │
│  ├─ API Gateway         ├─ Database/Service   ├─ Circuit      │
│  ├─ BFF (Backend        ├─ Saga Pattern       │  Breaker      │
│  │   for Frontend)      ├─ Event Sourcing     ├─ Retry +      │
│  ├─ Service Mesh        └─ CQRS               │  Backoff      │
│  └─ Message Broker                            ├─ Bulkhead     │
│                                               └─ Timeout      │
│  Deployment             Observability                         │
│  ├─ Sidecar             ├─ Distributed Tracing                │
│  ├─ Blue-Green          ├─ Correlation ID                     │
│  └─ Canary              └─ Health Check                       │
│                                                               │
└──────────────────────────────────────────────────────────────┘
```

---

## 2. Saga Pattern (Distributed Transactions)

```
Vấn đề: Order cần payment + inventory + shipping
        → không thể dùng DB transaction vì khác service

┌─ Choreography Saga (Event-based) ────────────────────────┐
│                                                           │
│  OrderService ──event──► PaymentService                   │
│       │                       │                           │
│       │              payment.success event                │
│       │                       │                           │
│       │              InventoryService                     │
│       │                       │                           │
│       │              inventory.reserved event              │
│       │                       │                           │
│       ◄──── saga.completed ───┘                           │
│                                                           │
│  Rollback: Compensating transactions (reverse each step)  │
└───────────────────────────────────────────────────────────┘

┌─ Orchestration Saga (Central coordinator) ───────────────┐
│                                                           │
│  SagaOrchestrator                                         │
│       ├──► 1. PaymentService.charge()                     │
│       │         ✅ → continue                              │
│       │         ❌ → saga.failed                           │
│       ├──► 2. InventoryService.reserve()                  │
│       │         ✅ → continue                              │
│       │         ❌ → PaymentService.refund() (compensate)  │
│       └──► 3. ShippingService.create()                    │
│                 ✅ → saga.completed                        │
│                 ❌ → reverse 1 & 2                         │
└───────────────────────────────────────────────────────────┘
```

---

## 3. Circuit Breaker Pattern

```
          ┌─────────┐    success     ┌─────────┐
          │  CLOSED  │ ◄──────────── │HALF-OPEN │
          │(normal)  │               │(test 1   │
          └────┬─────┘               │ request) │
               │                     └────┬─────┘
          failures                        │
          exceed                     failure
          threshold                       │
               │                     ┌────▼─────┐
               └────────────────────►│   OPEN   │
                                     │(fail fast│
                                     │ no calls)│
                                     └────┬─────┘
                                          │
                                     timeout
                                     expires
                                          │
                                     ┌────▼─────┐
                                     │HALF-OPEN │
                                     └──────────┘
```

```typescript
class CircuitBreaker {
  private failures = 0;
  private state: 'CLOSED' | 'OPEN' | 'HALF_OPEN' = 'CLOSED';
  private nextAttempt = Date.now();

  constructor(
    private threshold = 5,
    private timeout = 30000, // 30s
  ) {}

  async call<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === 'OPEN') {
      if (Date.now() < this.nextAttempt) {
        throw new Error('Circuit is OPEN');
      }
      this.state = 'HALF_OPEN';
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  private onSuccess() {
    this.failures = 0;
    this.state = 'CLOSED';
  }

  private onFailure() {
    this.failures++;
    if (this.failures >= this.threshold) {
      this.state = 'OPEN';
      this.nextAttempt = Date.now() + this.timeout;
    }
  }
}

// Usage
const breaker = new CircuitBreaker(5, 30000);
const result = await breaker.call(() => shopifyAPI.getProducts());
```

---

## 4. API Gateway Pattern

```
┌─────────────────────────────────────────────────────┐
│                 API GATEWAY                          │
│                                                      │
│  Clients ──► Gateway ──┬──► User Service             │
│              │         ├──► Order Service             │
│              │         ├──► Product Service           │
│              │         └──► Payment Service           │
│              │                                       │
│  Responsibilities:                                   │
│  ✅ Authentication / Authorization                    │
│  ✅ Rate Limiting                                     │
│  ✅ Request Routing                                   │
│  ✅ Load Balancing                                    │
│  ✅ Response Aggregation                              │
│  ✅ SSL Termination                                   │
│  ✅ Logging / Monitoring                              │
└─────────────────────────────────────────────────────┘
```

---

## 5. Event Sourcing + CQRS

```
┌─ Event Sourcing ──────────────────────────────────────┐
│                                                        │
│  Thay vì lưu STATE hiện tại, lưu tất cả EVENTS:      │
│                                                        │
│  Event Store:                                          │
│  1. OrderCreated { orderId: 1, items: [...] }          │
│  2. PaymentReceived { orderId: 1, amount: 100 }        │
│  3. ItemShipped { orderId: 1, trackingId: 'abc' }      │
│  4. OrderCompleted { orderId: 1 }                      │
│                                                        │
│  → Replay events = rebuild current state               │
│  → Full audit trail                                    │
│  → Time travel (state at any point in time)            │
└────────────────────────────────────────────────────────┘

┌─ CQRS (thường dùng cùng Event Sourcing) ──────────────┐
│                                                        │
│  Command (Write)          Query (Read)                 │
│  ├─ CreateOrder           ├─ GetOrder                  │
│  ├─ UpdateOrder           ├─ ListOrders                │
│  └─ CancelOrder           └─ GetOrderStats             │
│       │                         │                      │
│  ┌────▼────┐             ┌──────▼─────┐               │
│  │Write DB │   sync/     │  Read DB    │               │
│  │(optimized│──event──►  │(optimized   │               │
│  │for write)│            │ for queries) │               │
│  └─────────┘             └─────────────┘               │
└────────────────────────────────────────────────────────┘
```

---

## 6. Retry & Exponential Backoff

```javascript
async function withRetry(fn, maxRetries = 3, baseDelay = 1000) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt === maxRetries) throw error;
      
      // Exponential backoff with jitter
      const delay = baseDelay * Math.pow(2, attempt);
      const jitter = delay * 0.5 * Math.random();
      await new Promise(r => setTimeout(r, delay + jitter));
    }
  }
}

// Usage
const result = await withRetry(
  () => shopifyAPI.getProducts(shopId),
  3,    // max 3 retries
  1000  // 1s → 2s → 4s (+ random jitter)
);
```

---

## 7. Câu hỏi phỏng vấn

### "Choreography vs Orchestration Saga - khi nào dùng?"

> **Choreography**: < 4 services, team độc lập, loosely coupled. Pro: simple, decoupled. Con: hard to debug, circular dependencies.
> **Orchestration**: complex flows, > 4 services, cần visibility. Pro: centralized logic, easy monitoring. Con: single point of failure.

### "Idempotency là gì? Vì sao quan trọng?"

> Request gửi nhiều lần cho cùng kết quả. Quan trọng vì network retry, duplicate webhooks. Implement: idempotency key (request ID) + check before processing.

### "Service discovery hoạt động thế nào?"

> **Client-side** (Netflix Eureka): client biết tất cả instances, tự load balance.
> **Server-side** (AWS ALB, K8s Service): load balancer routes requests, client chỉ biết 1 endpoint.
