# Security & Authentication - Câu hỏi phỏng vấn

## 1. OWASP Top 10 (Quan trọng nhất)

```
┌──────────────────────────────────────────────────────────┐
│                 OWASP TOP 10 (2021)                       │
├────┬─────────────────────────┬───────────────────────────┤
│ #  │ Vulnerability           │ Prevention                │
├────┼─────────────────────────┼───────────────────────────┤
│ 1  │ Broken Access Control   │ RBAC, least privilege     │
│ 2  │ Cryptographic Failures  │ bcrypt/argon2, TLS, no MD5│
│ 3  │ Injection (SQL/NoSQL)   │ Parameterized queries, ORM│
│ 4  │ Insecure Design         │ Threat modeling, SOLID    │
│ 5  │ Security Misconfiguration│ Helmet, env vars, CORS   │
│ 6  │ Vulnerable Components   │ npm audit, Snyk, Renovate │
│ 7  │ Auth Failures           │ MFA, rate limit, JWT best │
│ 8  │ Data Integrity Failures │ HMAC verify, signed pkgs  │
│ 9  │ Logging Failures        │ Structured logging, alerts│
│ 10 │ SSRF                    │ Whitelist URLs, no user   │
│    │                         │ controlled URLs in backend│
└────┴─────────────────────────┴───────────────────────────┘
```

---

## 2. JWT Deep Dive

```
┌─ JWT Structure ──────────────────────────────────────┐
│                                                       │
│  Header.Payload.Signature                             │
│                                                       │
│  Header:  { "alg": "HS256", "typ": "JWT" }           │
│  Payload: { "sub": "userId", "role": "admin",         │
│             "iat": 1711200000, "exp": 1711203600 }    │
│  Signature: HMACSHA256(base64(header).base64(payload),│
│                         SECRET_KEY)                    │
└───────────────────────────────────────────────────────┘

Access Token (short-lived: 15m) + Refresh Token (long-lived: 7d)

┌─ Auth Flow ──────────────────────────────────────────┐
│ 1. Login → Server creates access + refresh tokens     │
│ 2. Client sends access token in Authorization header  │
│ 3. Access token expired → send refresh token          │
│ 4. Server verifies refresh → issues new access token  │
│ 5. Refresh token expired → force re-login             │
└───────────────────────────────────────────────────────┘
```

```typescript
// JWT best practices
// ✅ Short expiry (15m access, 7d refresh)
// ✅ HttpOnly cookie for refresh token (prevents XSS)
// ✅ Token rotation (new refresh token on each use)
// ✅ Blocklist for revoked tokens (logout)
// ❌ Don't store sensitive data in payload (it's base64, not encrypted)
// ❌ Don't use localStorage for tokens (XSS vulnerable)
```

---

## 3. Shopify-Specific Security

```javascript
// 1. HMAC Verification (webhooks, OAuth callbacks)
function verifyShopifyHmac(query) {
  const { hmac, ...params } = query;
  const message = Object.keys(params).sort()
    .map(key => `${key}=${params[key]}`).join('&');
  const hash = crypto.createHmac('sha256', API_SECRET)
    .update(message).digest('hex');
  return crypto.timingSafeEqual(
    Buffer.from(hash), Buffer.from(hmac)
  ); // timing-safe comparison prevents timing attacks
}

// 2. Session Token (App Bridge)
// Shopify App Bridge tokens = signed JWT from Shopify
// Verify with Shopify's public key, not your secret

// 3. Content Security Policy
app.use(helmet.contentSecurityPolicy({
  directives: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", "https://cdn.shopify.com"],
    frameAncestors: ["https://*.myshopify.com", "https://admin.shopify.com"],
  },
}));
```

---

## 4. Common Attack Prevention

```javascript
// SQL Injection → Parameterized queries
// ❌ `SELECT * FROM users WHERE id = '${userId}'`
// ✅ `SELECT * FROM users WHERE id = $1`, [userId]

// NoSQL Injection → Input validation
// ❌ db.users.find({ email: req.body.email })
// ✅ db.users.find({ email: String(req.body.email) })

// XSS → Escape output + CSP headers
// CSRF → SameSite cookies + CSRF tokens
// Rate Limiting → express-rate-limit / Redis sliding window

// Password Hashing
const bcrypt = require('bcrypt');
const hash = await bcrypt.hash(password, 12); // 12 rounds
const isMatch = await bcrypt.compare(input, hash);
```

---

## 5. Câu hỏi phỏng vấn

### "JWT vs Session-based auth?"
> **JWT**: Stateless, scalable, no DB lookup. Con: can't revoke easily, payload visible.
> **Session**: Server-side state, easy revoke. Con: need shared store (Redis) for scaling.
> **Hybrid**: JWT access token (short) + session refresh token (Redis) = best of both.

### "Làm sao secure một API?"
> 1. HTTPS (TLS), 2. Auth (JWT/OAuth), 3. Rate limiting, 4. Input validation, 5. CORS, 6. Helmet headers, 7. Parameterized queries, 8. Logging + monitoring.
