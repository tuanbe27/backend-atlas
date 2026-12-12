# Docker & Containerization - Câu hỏi phỏng vấn

## 1. Docker Core Concepts

### Container vs VM — dễ hiểu

**Ví dụ:** VM = thuê nguyên 1 căn nhà (OS riêng, nặng). Container = thuê phòng trong cùng 1 nhà (share OS kernel, nhẹ).

```
┌─ Container ──────────────────┐    ┌─ VM ────────────────────────┐
│                              │    │                              │
│  ┌───────┐ ┌───────┐        │    │  ┌───────┐ ┌───────┐        │
│  │ App A │ │ App B │        │    │  │ App A │ │ App B │        │
│  ├───────┤ ├───────┤        │    │  ├───────┤ ├───────┤        │
│  │ Libs  │ │ Libs  │        │    │  │ Libs  │ │ Libs  │        │
│  └───┬───┘ └───┬───┘        │    │  ├───────┤ ├───────┤        │
│      └────┬────┘             │    │  │Guest  │ │Guest  │        │
│      ┌────▼────┐             │    │  │  OS   │ │  OS   │        │
│      │ Docker  │             │    │  └───┬───┘ └───┬───┘        │
│      │ Engine  │             │    │      └────┬────┘             │
│      ├─────────┤             │    │      ┌────▼────────┐        │
│      │ Host OS │             │    │      │ Hypervisor  │        │
│      └─────────┘             │    │      ├─────────────┤        │
│                              │    │      │   Host OS   │        │
│  ✅ Nhẹ (MB, start giây)     │    │      └─────────────┘        │
│  ✅ Share OS kernel           │    │                              │
│  ✅ Portable                  │    │  ❌ Nặng (GB, start phút)    │
│  ⚠️ Cùng OS family            │    │  ✅ Full isolation           │
└──────────────────────────────┘    └──────────────────────────────┘
```

### Docker Image vs Container

```
Image = Template (class)        → readonly, build từ Dockerfile
Container = Instance (object)   → running instance của Image

Dockerfile → (build) → Image → (run) → Container
                         │
                    Push → Registry (Docker Hub, ECR)
                         │
                    Pull → Bất kỳ server nào
```

---

## 2. Dockerfile Best Practices (Node.js)

```dockerfile
# ✅ Multi-stage build — giảm image size đáng kể
# Stage 1: Build
FROM node:20-alpine AS builder
WORKDIR /app

# Copy package files TRƯỚC (leverage cache)
COPY package*.json ./
RUN npm ci

# Copy source code SAU
COPY . .
RUN npm run build

# Xóa devDependencies
RUN npm prune --production

# Stage 2: Production (chỉ copy đúng cần)
FROM node:20-alpine AS runner
WORKDIR /app

# Non-root user (security)
RUN addgroup -g 1001 nodejs && adduser -S nestjs -u 1001

# Chỉ copy build output + production deps
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./

USER nestjs
EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=3s \
  CMD wget -qO- http://localhost:3000/health || exit 1

# Dùng node trực tiếp, KHÔNG dùng npm start
CMD ["node", "dist/main.js"]
```

### Checklist Dockerfile tốt

```
✅ Multi-stage builds          → Image size giảm ~70-80%
✅ Alpine base image            → node:20-alpine (~180MB vs ~900MB)
✅ Non-root user                → Security
✅ node command (không npm)     → Nhận SIGTERM đúng + skip npm overhead
✅ COPY package.json trước      → Docker cache tối ưu
✅ .dockerignore                → Loại node_modules, .git, .env, tests
✅ HEALTHCHECK                  → Container orchestrator biết app healthy
✅ npm ci (không npm install)   → Deterministic, dùng lockfile
```

### .dockerignore

```
node_modules
.git
.env
.env.*
dist
*.md
tests
coverage
.vscode
```

---

## 3. Docker Compose cho development

```yaml
# docker-compose.yml
version: '3.8'
services:
  app:
    build:
      context: .
      target: builder  # Dùng builder stage cho dev
    ports: ['3000:3000']
    environment:
      - NODE_ENV=development
      - DATABASE_URL=postgres://user:pass@db:5432/mydb
      - REDIS_URL=redis://redis:6379
    depends_on:
      db:
        condition: service_healthy
      redis:
        condition: service_started
    volumes:
      - ./src:/app/src     # Hot reload source code
      - /app/node_modules  # Prevent overwriting node_modules
    command: npm run start:dev

  db:
    image: postgres:15-alpine
    environment:
      POSTGRES_USER: user
      POSTGRES_PASSWORD: pass
      POSTGRES_DB: mydb
    ports: ['5432:5432']
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U user -d mydb']
      interval: 5s
      timeout: 5s
      retries: 5

  redis:
    image: redis:7-alpine
    ports: ['6379:6379']
    command: redis-server --maxmemory 256mb --maxmemory-policy allkeys-lru

  # Monitoring (optional)
  adminer:
    image: adminer
    ports: ['8080:8080']

volumes:
  pgdata:
```

**Commands hay dùng:**
```bash
docker compose up -d          # Start all services (background)
docker compose up -d --build  # Rebuild + start
docker compose down           # Stop + remove containers
docker compose logs -f app    # Xem logs của service "app"
docker compose exec app sh    # Shell vào container
docker compose ps             # Xem status services
```

---

## 4. Docker Networking

```
┌─ Docker Networks ────────────────────────────────────┐
│                                                       │
│  bridge (default):  Containers nói chuyện qua IP      │
│  host:              Container dùng network của host    │
│  none:              Không network                      │
│  overlay:           Multi-host (Docker Swarm/K8s)     │
│                                                       │
│  docker-compose tự tạo network cho tất cả services    │
│  → services gọi nhau bằng TÊN:                       │
│     db:5432 (không cần IP)                            │
│     redis:6379                                        │
│     app:3000                                          │
└───────────────────────────────────────────────────────┘
```

---

## 5. Docker Volumes

```
3 loại mount:

1. Volume (recommended) — Docker quản lý
   volumes: ['pgdata:/var/lib/postgresql/data']
   → Data persist qua container restart
   → Docker quản lý lifecycle

2. Bind mount — map folder host ↔ container
   volumes: ['./src:/app/src']
   → Dùng cho development (hot reload)
   → Thay đổi trên host → thấy trong container

3. tmpfs — lưu trong RAM (biến mất khi stop)
   → Dùng cho secrets, temp data
```

---

## 6. Container Orchestration

```
┌─ Docker Compose ──────┐    ┌─ Kubernetes (K8s) ────────────┐
│ • Dev / Staging        │    │ • Production                   │
│ • Single host          │    │ • Multi-host cluster           │
│ • docker-compose.yml   │    │ • Auto scaling                 │
│ • Đơn giản             │    │ • Self-healing (restart crash) │
│                        │    │ • Rolling updates              │
│                        │    │ • Service discovery            │
│                        │    │ • Load balancing               │
└────────────────────────┘    └────────────────────────────────┘

┌─ AWS ECS ────────────────────────────────────────────┐
│ • Managed container service (giống K8s nhưng AWS)    │
│ • Fargate = serverless containers (không quản server)│
│ • EC2 launch type = tự quản EC2 instances           │
│ • Tích hợp tốt với ALB, CloudWatch, ECR             │
└──────────────────────────────────────────────────────┘
```

---

## 7. Câu hỏi phỏng vấn

### "Image layer caching hoạt động thế nào?"

> Mỗi instruction trong Dockerfile tạo 1 **layer**. Docker **cache layer** nếu instruction + context không đổi. Vì vậy:
> - Đặt ít thay đổi ở TRÊN (COPY package.json)
> - Đặt nhiều thay đổi ở DƯỚI (COPY src)
> - Thay đổi 1 layer → rebuild tất cả layers SAU nó

```
Layer 1: FROM node:20-alpine     ← cached ✅
Layer 2: COPY package.json       ← cached ✅ (không đổi)
Layer 3: RUN npm ci              ← cached ✅ (package.json không đổi)
Layer 4: COPY . .                ← REBUILD (source code thay đổi)
Layer 5: RUN npm run build       ← REBUILD
```

### "Graceful shutdown trong container?"

```javascript
// QUAN TRỌNG: Docker stop gửi SIGTERM → chờ 10s → SIGKILL
// Node.js PHẢI xử lý SIGTERM để shutdown sạch

process.on('SIGTERM', async () => {
  console.log('SIGTERM received');
  
  // 1. Ngừng nhận request mới
  await server.close();
  
  // 2. Chờ request đang xử lý xong
  // 3. Đóng DB connections
  await db.disconnect();
  await redis.quit();
  
  process.exit(0);
});

// ⚠️ Dùng CMD ["node", "main.js"] KHÔNG dùng CMD ["npm", "start"]
// npm start → node là child process → KHÔNG nhận SIGTERM!
```

### "Container orchestration — K8s hay ECS?"

> - **ECS + Fargate**: Dễ hơn, serverless, không cần quản server, tích hợp AWS tốt. Phù hợp team nhỏ, all-in AWS.
> - **K8s (EKS)**: Powerful hơn, multi-cloud, community lớn. Phù hợp team lớn, cần flexibility.
> - **Shopify apps**: Thường dùng **ECS Fargate** hoặc **Heroku** (simple).

### "Debug container crash?"

```bash
# 1. Xem logs
docker logs <container_id>
docker logs --tail 100 -f <container_id>

# 2. Xem exit code
docker inspect <container_id> --format='{{.State.ExitCode}}'
# 0 = normal, 1 = error, 137 = OOM killed, 143 = SIGTERM

# 3. Shell vào container đang chạy
docker exec -it <container_id> sh

# 4. Xem resource usage
docker stats <container_id>
```

### "Docker security best practices?"

> 1. **Non-root user** (USER directive)
> 2. **Scan images** (`docker scout`, Trivy, Snyk)
> 3. **Minimal base image** (alpine, distroless)
> 4. **No secrets in image** (dùng env vars hoặc secrets manager)
> 5. **Read-only filesystem** (`--read-only` flag)
> 6. **Limit resources** (`--memory`, `--cpus`)
> 7. **Pin versions** (`FROM node:20.11-alpine`, không dùng `latest`)
