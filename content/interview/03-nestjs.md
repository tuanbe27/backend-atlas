# NestJS - Câu hỏi phỏng vấn

## 1. NestJS Core Concepts

### 1.1. NestJS Architecture - Module, Controller, Provider

**NestJS là gì?**

NestJS là một framework Node.js dùng TypeScript, lấy cảm hứng từ Angular. Nó giúp build backend có **cấu trúc rõ ràng**, dễ test và scale.

**3 thành phần chính:**
- **Module**: Hộp chứa — gom code liên quan lại (Controller + Service)
- **Controller**: Người nhận request — xử lý HTTP routes
- **Provider/Service**: Thợ làm việc — chứa business logic

```
┌────────────────────────────────────────────────────────-─┐
│                      Application                         │
│                                                          │
│  ┌────────────────────────────────────────────────────┐  │
│  │                    AppModule                       │  │
│  │                                                    │  │
│  │  ┌─────────────────-┐      ┌─────────────────┐     │  │
│  │  │   UserModule     │      │  OrderModule    │     │  │
│  │  │                  │      │                 │     │  │
│  │  │  ┌────────────┐  │      │  ┌────────────┐ │     │  │
│  │  │  │ Controller │  │      │  │ Controller │ │     │  │
│  │  │  │ Service    │  │      │  │ Service    │ │     │  │
│  │  │  │ Repository │  │      │  │ Repository │ │     │  │
│  │  │  └────────────┘  │      │  └────────────┘ │     │  │
│  │  │                  │      │                 │     │  │
│  │  └─────────────────-┘      └─────────────────┘     │  │
│  │                                                    │  │
│  └────────────────────────────────────────────────────┘  │
│                                                          │
└────────────────────────────────────────────────────────-─┘
```

```typescript
// Module - tổ chức code thành functional units
@Module({
  imports: [TypeOrmModule.forFeature([User])],
  controllers: [UserController],
  providers: [UserService, UserRepository],
  exports: [UserService], // expose cho module khác dùng
})
export class UserModule {}

// Controller - handle HTTP requests
@Controller('users')
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Get(':id')
  @UseGuards(AuthGuard)
  async getUser(@Param('id') id: string): Promise<User> {
    return this.userService.findById(id);
  }
}

// Provider/Service - business logic
@Injectable()
export class UserService {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  async findById(id: string): Promise<User> {
    const user = await this.userRepo.findOne({ where: { id } });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }
}
```

---

### 1.2. Dependency Injection (DI) trong NestJS

**DI là gì? Giải thích đơn giản:**

Thay vì class **tự tạo** dependency (hardcoded), NestJS **tiêm (inject)** dependency vào qua constructor. 

```
// ❌ Không dùng DI → khó test, khó thay đổi
class OrderService {
  private db = new PostgresDB();  // ← tự tạo, hardcoded!
}

// ✅ Dùng DI → dễ test, dễ swap implementation
class OrderService {
  constructor(private db: Database) {} // ← NestJS inject cho bạn
}
// Test: inject MockDB. Production: inject PostgresDB. 
```

**5 cách register Provider:**

```typescript
// 1. Standard injection (phổ biến nhất)
@Injectable()
export class CatService {
  constructor(private readonly catRepository: CatRepository) {}
}

// 2. useClass - swap implementation
@Module({
  providers: [
    { provide: 'LOGGER', useClass: WinstonLogger }, // Dev: ConsoleLogger
  ],
})

// 3. useFactory - async/dynamic configuration
@Module({
  providers: [
    {
      provide: 'DATABASE_CONNECTION',
      useFactory: async (configService: ConfigService) => {
        const options = configService.get('database');
        return createConnection(options);
      },
      inject: [ConfigService],
    },
  ],
})

// 4. useValue - giá trị tĩnh
@Module({
  providers: [
    { provide: 'API_KEY', useValue: 'my-api-key' },
  ],
})

// 5. Inject custom token
@Injectable()
export class AppService {
  constructor(@Inject('API_KEY') private apiKey: string) {}
}
```

**3 loại Scopes:**
```typescript
@Injectable({ scope: Scope.DEFAULT })     // Singleton (default) - 1 instance cho toàn app
@Injectable({ scope: Scope.REQUEST })      // Mỗi request tạo instance MỚI
@Injectable({ scope: Scope.TRANSIENT })    // Mỗi lần inject tạo instance MỚI
```

> 💡 **Câu hỏi hay:** "Khi nào dùng REQUEST scope?"
> → Khi service cần data khác nhau mỗi request (như tenant info trong multi-tenant app).
> ⚠️ REQUEST scope chậm hơn vì phải tạo instance mới mỗi request.

---

### 1.3. Middleware vs Guard vs Interceptor vs Pipe vs Filter

**Request lifecycle pipeline — thứ tự chạy:**

```
                        NestJS Request Pipeline
                        
Client ──► Middleware ──► Guard ──► Interceptor ──► Pipe ──► Controller
                                    (before)                     │
                                                                 ▼
Client ◄── Exception  ◄── Interceptor ◄──────────────── Controller
           Filter           (after)                    (return response)
```

| Layer | Chạy khi | Mục đích | Ví dụ |
|-------|----------|----------|-------|
| **Middleware** | Mọi request | Pre-process (logging, CORS) | `LoggerMiddleware` |
| **Guard** | Trước Controller | Auth: cho phép hay từ chối? | `AuthGuard`, `RolesGuard` |
| **Interceptor** | Trước + sau Controller | Transform data, cache, timing | `CacheInterceptor` |
| **Pipe** | Trước Controller | Validate & transform input | `ValidationPipe` |
| **Filter** | Khi có Exception | Format error responses | `HttpExceptionFilter` |

```typescript
// Guard - kiểm tra quyền
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.get<string[]>('roles', context.getHandler());
    if (!requiredRoles) return true; // No roles required = allowed
    const { user } = context.switchToHttp().getRequest();
    return requiredRoles.some(role => user.roles?.includes(role));
  }
}

// Custom Decorator cho Guard
@SetMetadata('roles', ['admin'])
@UseGuards(RolesGuard)
@Delete(':id')
deleteUser(@Param('id') id: string) { /* ... */ }

// Interceptor - response transform + timing
@Injectable()
export class TransformInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const now = Date.now();
    return next.handle().pipe(
      map(data => ({
        success: true,
        data,
        duration: `${Date.now() - now}ms`,
        timestamp: new Date().toISOString(),
      })),
    );
  }
}

// Pipe - validation (global setup)
// main.ts
app.useGlobalPipes(new ValidationPipe({
  whitelist: true,          // Strip properties not in DTO
  forbidNonWhitelisted: true, // Throw error if extra properties
  transform: true,          // Auto-transform to DTO type
}));

// Exception Filter
@Catch(HttpException)
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    const status = exception.getStatus();
    
    response.status(status).json({
      statusCode: status,
      message: exception.message,
      timestamp: new Date().toISOString(),
      path: ctx.getRequest().url,
    });
  }
}
```

---

### 1.4. Microservices với NestJS

```typescript
// main.ts - Microservice setup
const app = await NestFactory.createMicroservice<MicroserviceOptions>(
  AppModule,
  {
    transport: Transport.RMQ, // hoặc TCP, REDIS, KAFKA, GRPC
    options: {
      urls: ['amqp://localhost:5672'],
      queue: 'orders_queue',
      queueOptions: { durable: true },
    },
  },
);
await app.listen();

// Pattern-based messaging
@Controller()
export class OrderController {
  // Message pattern (request-response) — chờ kết quả
  @MessagePattern({ cmd: 'get_order' })
  getOrder(@Payload() data: { id: string }) {
    return this.orderService.findById(data.id);
  }

  // Event pattern (pub-sub) — fire and forget
  @EventPattern('order_created')
  handleOrderCreated(@Payload() data: OrderCreatedEvent) {
    this.analyticsService.trackOrder(data);
  }
}

// Client side - gửi message từ API Gateway
@Injectable()
export class ApiGateway {
  constructor(
    @Inject('ORDER_SERVICE') private client: ClientProxy,
  ) {}

  getOrder(id: string) {
    return this.client.send({ cmd: 'get_order' }, { id }); // request-response
  }

  emitOrderCreated(order: Order) {
    this.client.emit('order_created', order); // fire & forget
  }
}
```

---

### 1.5. CQRS Pattern trong NestJS

**CQRS = Command Query Responsibility Segregation**

```
Write (Command)                    Read (Query)
──────────────                     ─────────────
CreateOrder ──► Write DB           GetOrder ──► Read DB (optimized)
UpdateOrder     (normalized)       ListOrders    (denormalized/cached)
CancelOrder                       GetStats
```

```typescript
// Command - thay đổi state
export class CreateOrderCommand {
  constructor(
    public readonly userId: string,
    public readonly items: OrderItem[],
  ) {}
}

@CommandHandler(CreateOrderCommand)
export class CreateOrderHandler implements ICommandHandler<CreateOrderCommand> {
  async execute(command: CreateOrderCommand): Promise<Order> {
    const order = new Order(command.userId, command.items);
    await this.orderRepo.save(order);
    this.eventBus.publish(new OrderCreatedEvent(order.id));
    return order;
  }
}

// Usage in Controller
@Post()
create(@Body() dto: CreateOrderDto) {
  return this.commandBus.execute(new CreateOrderCommand(dto.userId, dto.items));
}

@Get(':id')
find(@Param('id') id: string) {
  return this.queryBus.execute(new GetOrderQuery(id));
}
```

---

### 1.6. Testing trong NestJS

```typescript
// Unit test - mock dependencies
describe('UserService', () => {
  let service: UserService;
  let repository: jest.Mocked<Repository<User>>;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        UserService,
        {
          provide: getRepositoryToken(User),
          useValue: {
            findOne: jest.fn(),
            save: jest.fn(),
            find: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(UserService);
    repository = module.get(getRepositoryToken(User));
  });

  it('should find user by id', async () => {
    const mockUser = { id: '1', name: 'Tuấn' };
    repository.findOne.mockResolvedValue(mockUser as User);

    const result = await service.findById('1');
    expect(result).toEqual(mockUser);
    expect(repository.findOne).toHaveBeenCalledWith({ where: { id: '1' } });
  });

  it('should throw NotFoundException', async () => {
    repository.findOne.mockResolvedValue(null);
    
    await expect(service.findById('999'))
      .rejects.toThrow(NotFoundException);
  });
});

// E2E test
describe('UserController (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe());
    await app.init();
  });

  afterAll(() => app.close());

  it('/users/:id (GET)', () => {
    return request(app.getHttpServer())
      .get('/users/1')
      .expect(200)
      .expect({ id: '1', name: 'Tuấn' });
  });
});
```

---

## 2. Câu hỏi phỏng vấn bổ sung

### Q1: "NestJS khác Express thế nào? Tại sao chọn NestJS?"

> **Express**: Minimal, không có ý kiến (unopinionated). Developer tự quyết cấu trúc. Nhanh cho MVP.
> 
> **NestJS**: Opinionated, có cấu trúc sẵn (Module/Controller/Service). Có DI, decorators, built-in validation. Giống Angular.
>
> | | Express | NestJS |
> |---|---|---|
> | Learning curve | Thấp | Trung bình |
> | Cấu trúc | Tự do | Convention-based |
> | TypeScript | Optional | Default |
> | DI | Không có | Built-in |
> | Testing | Tự setup | Built-in (Jest) |
> | Scalability | Manual | Microservices ready |
>
> **Chọn NestJS khi:** Dự án lớn, team nhiều người, cần cấu trúc rõ ràng, microservices.
> **Chọn Express khi:** Prototype, API nhỏ, cần tối đa performance.

---

### Q2: "Circular dependency là gì? Cách xử lý trong NestJS?"

```typescript
// ❌ Circular dependency: A inject B, B inject A
@Injectable()
export class ServiceA {
  constructor(private serviceB: ServiceB) {} // A → B
}
@Injectable()
export class ServiceB {
  constructor(private serviceA: ServiceA) {} // B → A → 💥 Error!
}

// ✅ Fix 1: forwardRef()
@Injectable()
export class ServiceA {
  constructor(
    @Inject(forwardRef(() => ServiceB))
    private serviceB: ServiceB,
  ) {}
}

// ✅ Fix 2 (tốt hơn): Tách logic chung ra service riêng
@Injectable()
export class SharedService { /* logic dùng chung */ }
// ServiceA và ServiceB đều inject SharedService thay vì inject nhau
```

---

### Q3: "Làm sao config NestJS cho production?"

```typescript
// 1. Configuration Module
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: Joi.object({
        PORT: Joi.number().default(3000),
        DATABASE_URL: Joi.string().required(),
        REDIS_URL: Joi.string().required(),
        JWT_SECRET: Joi.string().required(),
      }),
    }),
  ],
})
export class AppModule {}

// 2. Helmet + CORS + Compression + Validation
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  
  app.use(helmet());
  app.enableCors({ origin: ['https://yourdomain.com'] });
  app.use(compression());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableShutdownHooks(); // Graceful shutdown
  
  await app.listen(process.env.PORT || 3000);
}
```

---

### Q4: "Custom Decorators trong NestJS?"

```typescript
// 1. Param decorator - lấy user từ request
export const CurrentUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
// Usage: @Get('profile') getProfile(@CurrentUser() user: User)

// 2. Custom decorator kết hợp nhiều decorators
export function Auth(...roles: string[]) {
  return applyDecorators(
    SetMetadata('roles', roles),
    UseGuards(AuthGuard('jwt'), RolesGuard),
    ApiBearerAuth(),  // Swagger
  );
}
// Usage: @Auth('admin') @Delete(':id') deleteUser()

// 3. Custom decorator cho Shopify shop
export const CurrentShop = createParamDecorator(
  (data: unknown, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    return request.shop; // Set by ShopifyAuthMiddleware
  },
);
// Usage: @Get('products') getProducts(@CurrentShop() shop: Shop)
```

---

### Q5: "NestJS lifecycle hooks là gì?"

```typescript
@Injectable()
export class AppService implements OnModuleInit, OnModuleDestroy {
  // Chạy khi module khởi tạo xong → init connections
  async onModuleInit() {
    await this.connectToDatabase();
    await this.warmUpCache();
    console.log('App initialized');
  }

  // Chạy khi module bị destroy → cleanup
  async onModuleDestroy() {
    await this.disconnectDatabase();
    await this.closeRedis();
    console.log('App cleaned up');
  }
}

// Lifecycle order:
// 1. onModuleInit()       → Module khởi tạo
// 2. onApplicationBootstrap() → App sẵn sàng
// 3. onModuleDestroy()    → App đang tắt
// 4. beforeApplicationShutdown() → Trước khi shutdown
// 5. onApplicationShutdown() → App đã shutdown
```

---

### Q6: "Caching trong NestJS?"

```typescript
// 1. Setup cache module (Redis)
@Module({
  imports: [
    CacheModule.register({
      store: redisStore,
      host: 'localhost',
      port: 6379,
      ttl: 300, // 5 minutes
    }),
  ],
})

// 2. Auto-caching với Interceptor (cách đơn giản nhất)
@Controller('products')
export class ProductController {
  @UseInterceptors(CacheInterceptor)
  @CacheTTL(600) // 10 minutes
  @Get()
  findAll() {
    return this.productService.findAll(); // Chỉ gọi DB lần đầu
  }
}

// 3. Manual caching (kiểm soát nhiều hơn)
@Injectable()
export class ProductService {
  constructor(@Inject(CACHE_MANAGER) private cache: Cache) {}

  async getProduct(id: string) {
    const cacheKey = `product:${id}`;
    const cached = await this.cache.get(cacheKey);
    if (cached) return cached;

    const product = await this.productRepo.findOne({ where: { id } });
    await this.cache.set(cacheKey, product, { ttl: 300 });
    return product;
  }

  async updateProduct(id: string, data: UpdateProductDto) {
    await this.productRepo.update(id, data);
    await this.cache.del(`product:${id}`); // Invalidate cache!
  }
}
```

---

### Q7: "Rate Limiting trong NestJS?"

```typescript
// @nestjs/throttler
@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [
        { ttl: 60000, limit: 100 }, // 100 requests / 60 seconds
      ],
    }),
  ],
})
export class AppModule {}

// Apply globally
@UseGuards(ThrottlerGuard)
@Controller('api')
export class ApiController {
  
  // Override cho endpoint cụ thể
  @Throttle({ default: { ttl: 60000, limit: 5 } }) // Chỉ 5 requests/min
  @Post('login')
  login() { /* ... */ }

  @SkipThrottle() // Bỏ qua rate limit
  @Get('health')
  health() { return 'OK'; }
}
```

---

### Q8: "Versioning API trong NestJS?"

```typescript
// main.ts - enable versioning
app.enableVersioning({
  type: VersioningType.URI,        // /v1/users, /v2/users
  // type: VersioningType.HEADER,  // Custom header: X-API-Version
  // type: VersioningType.MEDIA_TYPE, // Accept: application/json;v=2
});

// Controller level
@Controller({ path: 'users', version: '1' })
export class UserV1Controller {
  @Get()
  findAll() { return 'V1 - basic user list'; }
}

@Controller({ path: 'users', version: '2' })
export class UserV2Controller {
  @Get()
  findAll() { return 'V2 - user list with pagination + filtering'; }
}

// Method level - cùng 1 controller
@Controller('users')
export class UserController {
  @Version('1')
  @Get()
  findAllV1() { return 'V1'; }

  @Version('2')
  @Get()
  findAllV2() { return 'V2'; }
}
```

---

### Q9: "Swagger/OpenAPI trong NestJS?"

```typescript
// main.ts
const config = new DocumentBuilder()
  .setTitle('Shopify App API')
  .setVersion('1.0')
  .addBearerAuth()
  .build();
const document = SwaggerModule.createDocument(app, config);
SwaggerModule.setup('api-docs', app, document);

// DTO - auto-generate docs
export class CreateOrderDto {
  @ApiProperty({ example: 'user_123', description: 'User ID' })
  @IsString()
  userId: string;

  @ApiProperty({ type: [OrderItemDto], description: 'Order items' })
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];
}

// Controller
@ApiTags('Orders')
@ApiBearerAuth()
@Controller('orders')
export class OrderController {
  @ApiOperation({ summary: 'Create a new order' })
  @ApiResponse({ status: 201, description: 'Order created' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  @Post()
  create(@Body() dto: CreateOrderDto) { /* ... */ }
}
```

---

### Q10: "Dynamic Modules là gì?"

```typescript
// Dynamic module = module nhận config tại thời điểm import

// database.module.ts
@Module({})
export class DatabaseModule {
  static forRoot(options: DatabaseOptions): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [
        {
          provide: 'DATABASE_OPTIONS',
          useValue: options,
        },
        {
          provide: 'DATABASE_CONNECTION',
          useFactory: async (opts: DatabaseOptions) => {
            return createConnection(opts);
          },
          inject: ['DATABASE_OPTIONS'],
        },
      ],
      exports: ['DATABASE_CONNECTION'],
    };
  }
}

// Usage trong AppModule
@Module({
  imports: [
    DatabaseModule.forRoot({
      host: 'localhost',
      port: 5432,
      database: 'mydb',
    }),
  ],
})
export class AppModule {}

// 💡 Giống cách TypeOrmModule.forRoot() và ConfigModule.forRoot() hoạt động!
```
