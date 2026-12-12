# Design Patterns & SOLID - Câu hỏi phỏng vấn

> 🔥 **Chủ đề quan trọng nhất cho Senior** - Được hỏi gần như 100% các buổi phỏng vấn

## 1. SOLID Principles

```
S ─ Single Responsibility    Mỗi class chỉ có 1 lý do để thay đổi
O ─ Open/Closed              Mở rộng (extend) ✅, sửa đổi (modify) ❌
L ─ Liskov Substitution      Subclass phải thay thế được parent class
I ─ Interface Segregation     Nhiều interface nhỏ > 1 interface lớn
D ─ Dependency Inversion      Depend on abstractions, not concretions
```

### S - Single Responsibility Principle

```typescript
// ❌ Vi phạm SRP - User class làm quá nhiều việc
class UserService {
  createUser(data) { /* save DB */ }
  sendEmail(email) { /* send email */ }
  generateReport() { /* create PDF */ }
  validatePassword() { /* check strength */ }
}

// ✅ Tuân thủ SRP - mỗi class 1 nhiệm vụ
class UserService { createUser(data) { /* save DB */ } }
class EmailService { sendEmail(email) { /* send email */ } }
class ReportService { generateReport() { /* create PDF */ } }
class PasswordValidator { validate(pw) { /* check strength */ } }
```

### O - Open/Closed Principle

```typescript
// ❌ Vi phạm - phải sửa code khi thêm discount type mới
class DiscountCalculator {
  calculate(type: string, price: number) {
    if (type === 'percentage') return price * 0.9;
    if (type === 'fixed') return price - 10;
    // Thêm type mới → sửa function này → risk bug!
  }
}

// ✅ Tuân thủ OCP - extend bằng cách thêm class mới
interface DiscountStrategy {
  calculate(price: number): number;
}
class PercentageDiscount implements DiscountStrategy {
  constructor(private percent: number) {}
  calculate(price: number) { return price * (1 - this.percent / 100); }
}
class FixedDiscount implements DiscountStrategy {
  constructor(private amount: number) {}
  calculate(price: number) { return price - this.amount; }
}
class BuyOneGetOne implements DiscountStrategy {
  calculate(price: number) { return price / 2; }
}
// 👆 Thêm BOGO → tạo class mới, KHÔNG sửa code cũ
```

### L - Liskov Substitution Principle

```typescript
// ❌ Vi phạm LSP - Square thay đổi behavior khi extend Rectangle
class Rectangle {
  setWidth(w: number) { this.width = w; }
  setHeight(h: number) { this.height = h; }
  area() { return this.width * this.height; }
}
class Square extends Rectangle {
  setWidth(w: number) { this.width = w; this.height = w; } // ⚠️ Side effect!
}
// rect.setWidth(5); rect.setHeight(3); rect.area() → expect 15
// Nhưng Square → area = 9! → Vi phạm LSP

// ✅ Tuân thủ - dùng interface riêng
interface Shape { area(): number; }
class Rectangle implements Shape {
  constructor(private w: number, private h: number) {}
  area() { return this.w * this.h; }
}
class Square implements Shape {
  constructor(private side: number) {}
  area() { return this.side ** 2; }
}
```

### I - Interface Segregation Principle

```typescript
// ❌ Vi phạm ISP - interface quá lớn
interface Worker {
  work(): void;
  eat(): void;
  sleep(): void;
  code(): void;
}
// Robot phải implement eat() và sleep()? → vô lý!

// ✅ Tuân thủ ISP - tách thành nhiều interface nhỏ
interface Workable { work(): void; }
interface Eatable { eat(): void; }
interface Codeable { code(): void; }

class Human implements Workable, Eatable, Codeable { /*...*/ }
class Robot implements Workable, Codeable { /* không cần eat */ }
```

### D - Dependency Inversion Principle

```typescript
// ❌ Depend on concrete class (coupling cao)
class OrderService {
  private db = new PostgresDB();       // ← hardcoded!
  private mailer = new SendGridMailer(); // ← hardcoded!
}

// ✅ Depend on abstraction (interface)
interface Database { save(data: any): Promise<void>; }
interface Mailer { send(to: string, body: string): Promise<void>; }

class OrderService {
  constructor(
    private db: Database,     // ← inject interface
    private mailer: Mailer,   // ← inject interface
  ) {}
}
// Test: inject MockDB. Prod: inject PostgresDB.
// Swap SendGrid → Mailgun: chỉ đổi inject, không sửa OrderService!
```

---

## 2. Design Patterns (Top patterns cho Backend)

### Creational Patterns

```
┌────────────┬──────────────────────────────────────────────────┐
│ Pattern    │ Khi nào dùng                                     │
├────────────┼──────────────────────────────────────────────────┤
│ Singleton  │ Database connection, Logger, Config               │
│ Factory    │ Tạo objects theo điều kiện (payment gateway)      │
│ Abstract   │ Family of related objects (light/dark theme)      │
│   Factory  │                                                   │
│ Builder    │ Object phức tạp nhiều optional params              │
│ Prototype  │ Clone objects expensive to create                 │
└────────────┴──────────────────────────────────────────────────┘
```

```typescript
// SINGLETON — chỉ 1 instance duy nhất
class DatabaseConnection {
  private static instance: DatabaseConnection;
  private constructor() {} // private constructor!
  
  static getInstance(): DatabaseConnection {
    if (!this.instance) {
      this.instance = new DatabaseConnection();
    }
    return this.instance;
  }
}
// Trong NestJS → providers mặc định là Singleton rồi!

// FACTORY — tạo object theo điều kiện
interface PaymentGateway { charge(amount: number): Promise<void>; }

class StripeGateway implements PaymentGateway { /* ... */ }
class PayPalGateway implements PaymentGateway { /* ... */ }
class ShopifyPayments implements PaymentGateway { /* ... */ }

class PaymentFactory {
  static create(type: string): PaymentGateway {
    const gateways: Record<string, new () => PaymentGateway> = {
      stripe: StripeGateway,
      paypal: PayPalGateway,
      shopify: ShopifyPayments,
    };
    const Gateway = gateways[type];
    if (!Gateway) throw new Error(`Unknown payment: ${type}`);
    return new Gateway();
  }
}

// BUILDER — xây dựng query phức tạp
class QueryBuilder {
  private query: any = {};
  where(field: string, value: any) { this.query[field] = value; return this; }
  limit(n: number) { this.query.limit = n; return this; }
  sort(field: string, order: 'asc' | 'desc' = 'asc') { 
    this.query.sort = { [field]: order }; return this; 
  }
  select(...fields: string[]) { this.query.fields = fields; return this; }
  build() { return this.query; }
}

const query = new QueryBuilder()
  .where('status', 'active')
  .where('shopId', 'shop1')
  .select('name', 'price')
  .sort('createdAt', 'desc')
  .limit(20)
  .build();
```

### Structural Patterns

```typescript
// ADAPTER — wrap external API format → internal format
class ShopifyAPIAdapter {
  constructor(private shopifyClient: ShopifyClient) {}

  async getProducts(): Promise<Product[]> {
    const response = await this.shopifyClient.graphql(PRODUCTS_QUERY);
    // Transform Shopify edges/nodes → flat array
    return response.data.products.edges.map(({ node }) => ({
      id: node.id,
      title: node.title,
      price: parseFloat(node.variants.edges[0]?.node?.price || '0'),
    }));
  }
}

// DECORATOR — thêm behavior mà KHÔNG sửa class gốc
class BasicLogger {
  log(msg: string) { console.log(msg); }
}
class TimestampLogger {
  constructor(private logger: BasicLogger) {}
  log(msg: string) {
    this.logger.log(`[${new Date().toISOString()}] ${msg}`); // Thêm timestamp
  }
}
class JsonLogger {
  constructor(private logger: BasicLogger) {}
  log(msg: string) {
    this.logger.log(JSON.stringify({ message: msg, level: 'info' }));
  }
}

// PROXY — caching, logging, access control
class CachedProductService {
  constructor(private productService: ProductService, private cache: Redis) {}

  async getProduct(id: string): Promise<Product> {
    const cached = await this.cache.get(`product:${id}`);
    if (cached) return JSON.parse(cached);
    const product = await this.productService.getProduct(id);
    await this.cache.setex(`product:${id}`, 300, JSON.stringify(product));
    return product;
  }
}
```

### Behavioral Patterns

```typescript
// STRATEGY — thuế theo quốc gia (swap algorithm at runtime)
interface TaxStrategy { calculate(amount: number): number; }
class USTax implements TaxStrategy { calculate(a: number) { return a * 0.08; } }
class EUTax implements TaxStrategy { calculate(a: number) { return a * 0.20; } }
class VNTax implements TaxStrategy { calculate(a: number) { return a * 0.10; } }

class OrderService {
  constructor(private taxStrategy: TaxStrategy) {}
  calculateTotal(amount: number) {
    return amount + this.taxStrategy.calculate(amount);
  }
}
// new OrderService(new VNTax()).calculateTotal(100) → 110

// OBSERVER — event-driven (NestJS EventEmitter)
orderEvents.on('order.created', (order) => emailService.sendConfirmation(order));
orderEvents.on('order.created', (order) => analyticsService.track(order));
orderEvents.on('order.created', (order) => inventoryService.reduce(order));
// Thêm behavior mới → thêm listener, KHÔNG sửa order logic!

// CHAIN OF RESPONSIBILITY — middleware pattern
// Express/NestJS middleware chính là pattern này:
// Request → Logger → Auth → RateLimit → Controller
// Mỗi middleware xử lý → next() → middleware tiếp

// REPOSITORY — tách data access khỏi business logic
interface OrderRepository {
  findById(id: string): Promise<Order>;
  save(order: Order): Promise<Order>;
  findByShop(shopId: string, page: number): Promise<Order[]>;
}

class PrismaOrderRepository implements OrderRepository {
  findById(id: string) { return prisma.order.findUnique({ where: { id } }); }
  save(order: Order) { return prisma.order.create({ data: order }); }
  findByShop(shopId: string, page: number) {
    return prisma.order.findMany({
      where: { shopId },
      skip: (page - 1) * 20,
      take: 20,
    });
  }
}
// Test: new MockOrderRepository() → không cần DB thật!
```

---

## 3. Câu hỏi phỏng vấn

### "SOLID principles relate to microservices như thế nào?"

> Mỗi microservice = **SRP** (1 business domain). **OCP**: thêm feature = thêm service mới. **DIP**: services communicate qua interfaces (API contracts), không depend trực tiếp. **ISP**: API chỉ expose methods client cần.

### "Khi nào thì nên break SOLID?"

> Khi **YAGNI** (You Ain't Gonna Need It) quan trọng hơn. Startup cần ship nhanh → over-engineering SOLID cho 1 feature nhỏ lãng phí. Refactor khi code grows. **Rule of three**: Nếu pattern lặp 3 lần → refactor.

### "Design patterns bạn hay dùng nhất trong Shopify app?"

> - **Factory** cho payment/shipping providers
> - **Strategy** cho discount calculation, tax by country
> - **Observer** cho webhook events
> - **Adapter** cho wrapping Shopify API (edges/nodes → flat)
> - **Repository** cho data access layer (dễ test + swap DB)
> - **Builder** cho complex queries
> - **Proxy/Decorator** cho caching layer

### "DRY vs WET - khi nào duplicate code là OK?"

> **DRY** (Don't Repeat Yourself) là tốt nhưng:
> - 2 pieces looks same nhưng **evolve differently** → KHÔNG nên DRY
> - Microservices: mỗi service có thể duplicate models → OK (independence > DRY)
> - Premature abstraction tệ hơn duplication
> - **WET** = Write Everything Twice → duplicate lần 3 thì mới refactor

### "Clean Architecture / Hexagonal Architecture?"

```
┌─────────────────────────────────────────┐
│        Controllers / Routes             │ ← Infrastructure
│  ┌───────────────────────────────────┐  │
│  │         Use Cases / Services      │  │ ← Application
│  │  ┌─────────────────────────────┐  │  │
│  │  │    Entities / Domain Models │  │  │ ← Domain (core)
│  │  └─────────────────────────────┘  │  │
│  └───────────────────────────────────┘  │
│        Repositories / External APIs     │ ← Infrastructure
└─────────────────────────────────────────┘

Rule: Dependencies point INWARD
Domain layer KHÔNG depend on anything
Infrastructure depend on Domain (DIP)
```
