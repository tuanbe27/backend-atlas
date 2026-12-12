# Node.js - Câu hỏi phỏng vấn

> 📚 Tham khảo: [Node Best Practices](https://github.com/goldbergyoni/nodebestpractices) | [Node.js Interview Questions](https://github.com/sudheerj/nodejs-interview-questions)

---

## 1. Node.js là gì? Tại sao dùng Node.js?

**Giải thích đơn giản:**

Node.js là một **runtime environment** cho phép chạy JavaScript bên ngoài trình duyệt (trên server). Được xây dựng trên **V8 engine** của Google Chrome.

**Tại sao Node.js nhanh?**

Hãy tưởng tượng **nhà hàng** 🍜:
- **Truyền thống (Java, PHP):** Mỗi khách đến → thuê 1 phục vụ riêng (1 thread). 100 khách = cần 100 phục vụ → tốn tài nguyên.
- **Node.js:** Chỉ có 1 phục vụ siêu nhanh (1 thread). Nhận order → gửi bếp → không đứng chờ → nhận order khách tiếp. Bếp xong → trả món. → **Non-blocking I/O**.

```
Truyền thống (Multi-thread):                 Node.js (Single-thread):
┌──────────┐                                  ┌──────────┐
│ Request 1 │──► Thread 1 ──► chờ DB...        │ Request 1 │──┐
│ Request 2 │──► Thread 2 ──► chờ DB...        │ Request 2 │──┤ 1 Thread
│ Request 3 │──► Thread 3 ──► chờ DB...        │ Request 3 │──┤ xử lý tuần tự
│   ...     │    (tốn RAM)                     │   ...     │──┘ nhưng KHÔNG chờ
└──────────┘                                  └──────────┘
                                                    │
                                               I/O tasks gửi
                                               cho OS xử lý async
```

**Khi nào KHÔNG nên dùng Node.js?**
- ❌ Tính toán nặng (CPU-intensive): compression, machine learning, video encoding
- ❌ Ứng dụng cần multi-threading phức tạp
- ✅ API servers, real-time apps, microservices, I/O-heavy applications

---

## 2. Event Loop - Trái tim của Node.js

### Giải thích dễ hiểu

Hãy tưởng tượng Event Loop như một **vòng quay liên tục**:

```
Bạn có 3 loại "việc cần làm":

📌 1. Việc đang làm (Call Stack)     = Code đang chạy
📌 2. Việc ưu tiên (Microtask Queue) = Promise.then, process.nextTick
📌 3. Việc bình thường (Task Queue)  = setTimeout, setInterval, I/O

Quy tắc:
→ Làm hết code hiện tại (Stack)
→ Làm hết việc ưu tiên (Microtask)
→ Lấy 1 việc bình thường ra làm
→ Lại kiểm tra việc ưu tiên
→ Lặp lại...
```

### Ví dụ dễ hiểu nhất

```javascript
console.log('1 - Bắt đầu');              // 🔵 Sync - chạy ngay

setTimeout(() => {
  console.log('2 - setTimeout');          // 🟡 Macrotask - chờ
}, 0);

Promise.resolve().then(() => {
  console.log('3 - Promise');             // 🟢 Microtask - ưu tiên
});

console.log('4 - Kết thúc');             // 🔵 Sync - chạy ngay
```

**Output:**
```
1 - Bắt đầu       ← 🔵 Sync chạy trước
4 - Kết thúc       ← 🔵 Sync chạy trước  
3 - Promise        ← 🟢 Microtask ưu tiên hơn
2 - setTimeout     ← 🟡 Macrotask chạy sau cùng
```

**Tại sao?** Vì Event Loop luôn:
1. **Chạy hết code sync** → in `1`, `4`
2. **Xử lý hết microtasks** (Promise) → in `3`
3. **Xử lý macrotasks** (setTimeout) → in `2`

### 6 Phases của Node.js Event Loop (Nâng cao)

```
Event Loop chạy qua 6 giai đoạn, lặp đi lặp lại:

  ┌─► 1. TIMERS ──────────── setTimeout, setInterval callbacks
  │   2. PENDING CALLBACKS ── I/O callbacks bị hoãn từ vòng trước
  │   3. IDLE, PREPARE ────── Nội bộ Node.js (bạn không cần quan tâm)
  │   4. POLL ─────────────── Xử lý I/O mới (đọc file, network...)
  │   5. CHECK ────────────── setImmediate() callbacks
  └── 6. CLOSE CALLBACKS ──── socket.on('close'), cleanup

  💡 Giữa MỖI phase, Node.js sẽ:
     → Chạy hết process.nextTick() (ưu tiên nhất!)
     → Chạy hết Promise callbacks
```

### Thứ tự ưu tiên — nhớ như "xếp hàng VIP"

```
 🥇 process.nextTick()     ← VIP, chen hàng được, chạy ngay!
 🥈 Promise.then()         ← Ưu tiên cao
 🥉 setTimeout(fn, 0)      ← Bình thường
 4️⃣  setImmediate()         ← Chạy ở phase CHECK
 5️⃣  I/O callbacks          ← Chạy ở phase POLL
```

### Câu hỏi thường gặp: Output là gì?

```javascript
setImmediate(() => console.log('A - setImmediate'));
setTimeout(() => console.log('B - setTimeout'), 0);
process.nextTick(() => console.log('C - nextTick'));
Promise.resolve().then(() => console.log('D - Promise'));
console.log('E - sync');
```

<details><summary>Đáp án</summary>

```
E - sync         ← Sync chạy trước
C - nextTick     ← VIP nhất
D - Promise      ← Microtask
B - setTimeout   ← (timer vs immediate không xác định ở root level)
A - setImmediate
```

💡 **Mẹo nhớ:** Sync → nextTick → Promise → setTimeout/setImmediate

</details>

### Câu hỏi nâng cao: Khi nào `setTimeout(0)` vs `setImmediate` chạy trước?

```javascript
// ❓ Ở root level → thứ tự KHÔNG xác định (tùy tốc độ máy)
setTimeout(() => console.log('timeout'), 0);
setImmediate(() => console.log('immediate'));

// ✅ Trong I/O callback → setImmediate LUÔN LUÔN chạy trước
const fs = require('fs');
fs.readFile(__filename, () => {
  setTimeout(() => console.log('timeout'), 0);
  setImmediate(() => console.log('immediate'));
});
// Output: immediate rồi mới timeout (100% chắc chắn)
```

**Tại sao?** Vì trong I/O callback, code đang ở phase POLL → phase tiếp theo là CHECK (setImmediate) → rồi mới quay lại TIMERS (setTimeout).

---

## 3. Cluster vs Worker Threads

### Khi nào dùng cái nào?

**Ví dụ đời thực:**
- **Cluster** = Mở thêm quán ăn chi nhánh (mỗi chi nhánh hoạt động độc lập)
- **Worker Threads** = Thuê thêm đầu bếp trong cùng 1 quán (chia sẻ bếp)

```
┌──── CLUSTER (Multi-Process) ────────────────────────────┐
│                                                          │
│  Master Process                                          │
│  ├── fork() → Worker 1 (có V8 engine riêng, RAM riêng)  │
│  ├── fork() → Worker 2 (có V8 engine riêng, RAM riêng)  │
│  └── fork() → Worker 3 (có V8 engine riêng, RAM riêng)  │
│                                                          │
│  💡 Dùng khi: Scale HTTP server (chia request cho workers)│
│  📌 Workers chia sẻ PORT nhưng KHÔNG chia sẻ memory      │
│  📌 Giao tiếp qua IPC (Inter-Process Communication)     │
└──────────────────────────────────────────────────────────┘

┌──── WORKER THREADS (Multi-Thread) ──────────────────────┐
│                                                          │
│  Cùng 1 Process, nhiều Threads                           │
│  ├── Main Thread (Event Loop)                            │
│  ├── Worker Thread 1 (tính toán nặng)                    │
│  └── Worker Thread 2 (tính toán nặng)                    │
│                                                          │
│  💡 Dùng khi: CPU-intensive tasks (crypto, image resize) │
│  📌 Có thể chia sẻ memory (SharedArrayBuffer)            │
│  📌 Nhẹ hơn Cluster vì cùng process                     │
└──────────────────────────────────────────────────────────┘
```

```javascript
// Cluster example - scale HTTP server
const cluster = require('cluster');
const numCPUs = require('os').cpus().length;

if (cluster.isMaster) {
  console.log(`Master ${process.pid} đang chạy`);
  // Fork workers = số CPU cores
  for (let i = 0; i < numCPUs; i++) {
    cluster.fork();
  }
  cluster.on('exit', (worker) => {
    console.log(`Worker ${worker.process.pid} đã chết → fork mới`);
    cluster.fork(); // Auto-restart
  });
} else {
  // Workers chia sẻ port 3000
  app.listen(3000);
  console.log(`Worker ${process.pid} started`);
}

// Worker Threads example - hash password (CPU-intensive)
const { Worker } = require('worker_threads');

function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('./hash-worker.js', {
      workerData: { password }
    });
    worker.on('message', resolve);
    worker.on('error', reject);
  });
}
```

---

## 4. Streams — Xử lý data kiểu "chảy nước"

### Giải thích đơn giản

Bạn có file 2GB. Hai cách xử lý:
- **Cách 1 (không stream):** Đọc toàn bộ 2GB vào RAM → hết RAM → crash! 💥
- **Cách 2 (stream):** Đọc từng miếng nhỏ (chunk, ~64KB) → xử lý → đọc tiếp 🚿

```
Không dùng Stream:                      Dùng Stream:
File 2GB ──► [     RAM 2GB     ] 💥     File 2GB ──► [chunk 64KB] ──► xử lý
                                                  ──► [chunk 64KB] ──► xử lý
                                                  ──► [chunk 64KB] ──► xử lý
                                                  RAM chỉ dùng ~64KB! ✅
```

### 4 Loại Streams

```
┌── READABLE ──┐    ┌── TRANSFORM ──┐    ┌── WRITABLE ──┐
│ Đọc data     │───►│ Biến đổi data │───►│ Ghi data     │
│              │    │               │    │              │
│ • fs.read    │    │ • gzip nén    │    │ • fs.write   │
│ • http.req   │    │ • encrypt     │    │ • http.res   │
│ • stdin      │    │ • csv parse   │    │ • stdout     │
└──────────────┘    └───────────────┘    └──────────────┘

                    ┌── DUPLEX ─────┐
                    │ Vừa đọc, vừa │
                    │ ghi (2 chiều) │
                    │ • TCP socket  │
                    │ • WebSocket   │
                    └───────────────┘
```

### Backpressure là gì?

**Ví dụ:** Bạn rót nước (Readable) vào ly (Writable). Nếu rót quá nhanh → tràn!
→ **Backpressure** = cơ chế "dừng rót khi ly gần đầy".

```javascript
// ❌ Cách sai: manual pipe không xử lý backpressure
readable.on('data', (chunk) => {
  writable.write(chunk); // Nếu writable chậm → buffer tràn → crash!
});

// ✅ Cách đúng: pipeline tự xử lý backpressure + cleanup
const { pipeline } = require('stream/promises');

await pipeline(
  fs.createReadStream('bigfile.csv'),          // Đọc
  zlib.createGzip(),                            // Nén
  fs.createWriteStream('bigfile.csv.gz')        // Ghi
);
// Tự động: pause khi buffer đầy, resume khi buffer trống
```

---

## 5. Error Handling trong Node.js

### 2 loại lỗi cần phân biệt

```
┌── OPERATIONAL ERRORS ──────────────────────────────────┐
│ Lỗi "dự đoán được" — xử lý được, app vẫn chạy        │
│                                                         │
│ • User nhập sai data (validation)                       │
│ • API trả 404 (resource not found)                      │
│ • Database connection timeout                           │
│ • File not found                                        │
│ • Rate limit exceeded                                   │
│                                                         │
│ → Xử lý: try/catch, return error response               │
└─────────────────────────────────────────────────────────┘

┌── PROGRAMMER ERRORS ───────────────────────────────────┐
│ Lỗi "bugs" — KHÔNG xử lý được, phải fix code!          │
│                                                         │
│ • TypeError: cannot read property of undefined           │
│ • ReferenceError: x is not defined                       │
│ • Quên await async function                              │
│ • Logic sai trong business code                          │
│                                                         │
│ → Xử lý: CRASH & RESTART (process manager sẽ restart)   │
└─────────────────────────────────────────────────────────┘
```

```javascript
// ✅ Custom Error class cho Operational errors
class AppError extends Error {
  constructor(message, statusCode, isOperational = true) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    Error.captureStackTrace(this, this.constructor);
  }
}

// ✅ Central error handler
function errorHandler(error) {
  if (error.isOperational) {
    // Operational: log + respond gracefully
    logger.warn(error.message);
    return { statusCode: error.statusCode, message: error.message };
  }
  // Programmer error: log + crash + restart
  logger.error('UNEXPECTED ERROR:', error);
  process.exit(1); // PM2/Docker sẽ restart
}

// ✅ Bắt unhandled errors (QUAN TRỌNG — thiếu cái này = silent crash)
process.on('unhandledRejection', (reason) => {
  throw reason; // Chuyển thành uncaughtException
});
process.on('uncaughtException', (error) => {
  errorHandler(error);
});
```

---

## 6. Graceful Shutdown

**Tại sao quan trọng?** Khi server tắt (deploy, scale down), nếu tắt đột ngột:
- Request đang xử lý → client nhận lỗi 502
- Transaction DB → dữ liệu bị hỏng
- Message queue → mất message

```javascript
async function gracefulShutdown(signal) {
  console.log(`${signal} received. Shutting down gracefully...`);
  
  // 1. Không nhận request MỚI
  server.close();
  
  // 2. Chờ request ĐANG XỬ LÝ hoàn tất (timeout 30s)
  await new Promise(resolve => setTimeout(resolve, 30000));
  
  // 3. Đóng connections
  await db.disconnect();
  await redis.quit();
  await messageQueue.close();
  
  // 4. Thoát sạch sẽ
  console.log('Process terminated gracefully.');
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
```

---

## 7. Node Best Practices (Top 10)

> Từ [goldbergyoni/nodebestpractices](https://github.com/goldbergyoni/nodebestpractices)

### Architecture
1. **Chia folder theo business** (KHÔNG theo role)
```
// ❌ Sai: Theo technical role
├── controllers/    ← Tìm file liên quan → phải nhảy qua nhiều folders
├── services/
├── models/

// ✅ Đúng: Theo business component
├── orders/         ← Tất cả liên quan đến orders ở 1 chỗ
│   ├── order.controller.ts
│   ├── order.service.ts
│   └── order.model.ts
├── products/
│   ├── product.controller.ts
│   ├── product.service.ts
│   └── product.model.ts
```

2. **3 layers:** Controller (nhận request) → Service (business logic) → DAL (data access)

3. **Config validation:** Dùng Zod/Joi validate biến môi trường ngay khi start

### Error Handling
4. **Phân biệt** Operational vs Programmer errors (xem phần 5)
5. **Error handler tập trung** (không try/catch rải rác)  
6. **Graceful shutdown** (xem phần 6)

### Security
7. **Validate input** (Zod, class-validator)
8. **Helmet** cho HTTP headers
9. **Rate limiting** (express-rate-limit hoặc Redis)
10. **Non-root user** trong Docker

### Testing (AAA Pattern)
```javascript
describe('Order Service', () => {
  it('should calculate total with discount', () => {
    // Arrange - chuẩn bị data
    const order = { items: [{ price: 100, qty: 2 }], discount: 10 };
    
    // Act - gọi function cần test
    const total = orderService.calculateTotal(order);
    
    // Assert - kiểm tra kết quả
    expect(total).toBe(180); // (100*2) - 10% = 180
  });
});
```

---

## 8. Memory & Performance

### Phát hiện Memory Leak

```javascript
// Monitor memory sử dụng
setInterval(() => {
  const { heapUsed, heapTotal, rss } = process.memoryUsage();
  console.log({
    heapUsed: `${(heapUsed / 1024 / 1024).toFixed(1)} MB`,
    heapTotal: `${(heapTotal / 1024 / 1024).toFixed(1)} MB`,
    rss: `${(rss / 1024 / 1024).toFixed(1)} MB`, // tổng RAM đang dùng
  });
}, 10000);
```

### 4 nguyên nhân phổ biến gây Memory Leak

```javascript
// 1️⃣ Global variables tích tụ
const cache = {}; // ← chỉ thêm, không bao giờ xóa → leak!
// Fix: dùng Map có size limit hoặc TTL

// 2️⃣ Event listeners không remove
setInterval(() => {
  emitter.on('data', handler); // ← mỗi interval thêm 1 listener → leak!
}, 1000);
// Fix: emitter.once() hoặc removeListener()

// 3️⃣ Closure giữ reference lớn
function process() {
  const bigData = loadGigabyteData(); // ← closure giữ reference
  return () => bigData.length;        //    bigData không bao giờ được GC
}
// Fix: chỉ giữ data cần thiết, release references

// 4️⃣ Cache không có giới hạn
const userCache = new Map();
// Fix: LRU cache với max size + TTL
```

### libuv Thread Pool

```
Node.js xử lý I/O bằng 2 cách:

1. Network I/O → OS kernel (epoll/kqueue) → KHÔNG dùng thread pool
   Ví dụ: http, net, dns.resolve()

2. File I/O + một số thứ khác → libuv thread pool
   Ví dụ: fs.*, dns.lookup(), crypto, zlib
   
   Default: 4 threads
   Tăng: UV_THREADPOOL_SIZE=16 (max 1024)
   
   ⚠️ Nếu app dùng nhiều fs operations → tăng thread pool size
   ⚠️ Nếu app chỉ dùng network → không cần tăng
```

---

## 9. Câu hỏi phỏng vấn thêm

### "Node.js single-threaded nhưng sao xử lý được nhiều requests?"

> Node.js single-threaded **ở main thread** (Event Loop). Nhưng I/O tasks (đọc file, query DB, network) được **giao cho OS kernel hoặc libuv thread pool** xử lý song song. Main thread chỉ chịu trách nhiệm **nhận/trả kết quả**, không bao giờ "chờ" → nên xử lý được hàng nghìn requests cùng lúc.

### "Khi nào dùng `process.nextTick()` vs `setImmediate()`?"

> - `process.nextTick()`: Chạy **ngay sau** operation hiện tại, **trước** Event Loop. Dùng khi cần chạy code sau khi object khởi tạo nhưng trước khi I/O xảy ra.
> - `setImmediate()`: Chạy ở **vòng loop tiếp theo** (phase CHECK). Dùng khi muốn tách code ra khỏi current execution mà không block I/O.
> - ⚠️ `nextTick` quá nhiều → **starve I/O** (I/O không bao giờ chạy). Ưu tiên `setImmediate`.

### "require() hoạt động thế nào?"

> 1. **Resolve** đường dẫn (tìm file)
> 2. **Load** nội dung file
> 3. **Wrap** trong function: `(function(exports, require, module, __filename, __dirname) { ... })`
> 4. **Execute** function đó
> 5. **Cache** kết quả → lần require sau trả từ cache (singleton!)
> 
> 💡 Vì cache → `require` luôn trả cùng 1 instance = **Singleton pattern tự nhiên**.

### "CommonJS vs ESM?"

| | CommonJS (`require`) | ESM (`import`) |
|---|---|---|
| Syntax | `const x = require('./x')` | `import x from './x'` |
| Loading | Synchronous | Asynchronous |
| Caching | Module cache | Module cache |
| `this` | `module.exports` | `undefined` |
| Tree-shaking | ❌ Không | ✅ Có |
| Top-level await | ❌ | ✅ |
| Node.js | Default | `.mjs` hoặc `"type": "module"` |

### "Tại sao cần `--max-old-space-size`?"

> V8 có giới hạn heap mặc định (~1.7GB trên 64-bit). Nếu app dùng nhiều memory:
> ```bash
> node --max-old-space-size=4096 app.js  # Tăng lên 4GB
> ```
> Nhưng nếu phải tăng → nên kiểm tra memory leak trước!
