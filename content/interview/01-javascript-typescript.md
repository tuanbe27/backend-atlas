# JavaScript & TypeScript - Câu hỏi phỏng vấn

> 📚 Tham khảo: [33 JS Concepts](https://github.com/leonardomso/33-js-concepts) | [JS Questions by Lydia Hallie](https://github.com/lydiahallie/javascript-questions)

## 📋 33 Concepts cốt lõi cần nắm

### Fundamentals
1. Primitive Types (7 loại: string, number, bigint, boolean, undefined, null, symbol)
2. Primitives vs Objects (immutability, call-by-sharing)
3. Type Coercion (implicit conversion, 8 falsy values)
4. Equality Operators (`==` vs `===` vs `Object.is()`)
5. Scope & Closures (3 loại scope, var/let/const, lexical scoping)
6. Call Stack (stack frames, LIFO, execution context)

### Functions & Execution
7. Event Loop (call stack, task queue, microtasks)
8. IIFE, Modules & Namespaces

### Async JavaScript
9. Callbacks (error-first pattern, callback hell)
10. Promises (create, chain, combine, error handling)
11. async/await (try/catch, Promise.all, pitfalls)
12. Generators & Iterators (yield, lazy evaluation)

### Functional Programming
13. Higher-Order Functions
14. Pure Functions
15. map, reduce, filter
16. Recursion
17. Currying & Composition

---

## 1. JavaScript Core

### 1.1. Event Loop là gì? Giải thích cơ chế hoạt động

**Trả lời:**

Event Loop là cơ chế cho phép JavaScript thực thi code bất đồng bộ mặc dù là single-threaded.

**Diagram:**
```
┌──────────────────────────────────────────────────────┐
│                    CALL STACK                         │
│  ┌────────────────────────────────┐                  │
│  │  function c() { ... }          │ ← Thực thi LIFO │
│  │  function b() { c() }          │                  │
│  │  function a() { b() }          │                  │
│  └────────────────────────────────┘                  │
└──────────────────┬───────────────────────────────────┘
                   │
          ┌────────▼────────┐
          │   EVENT LOOP    │ ← Kiểm tra: Stack rỗng?
          │   (Vòng lặp)    │    → Lấy task từ queue
          └───┬─────────┬───┘
              │         │
    ┌─────────▼──┐  ┌───▼──────────────┐
    │ MICROTASK  │  │   MACROTASK      │
    │   QUEUE    │  │    QUEUE         │
    │ (Ưu tiên) │  │                  │
    │            │  │                  │
    │ • Promise  │  │ • setTimeout    │
    │   .then()  │  │ • setInterval   │
    │ • queueMi- │  │ • I/O callbacks │
    │   crotask  │  │ • setImmediate  │
    │ • Mutation │  │   (Node.js)     │
    │   Observer │  │                  │
    └────────────┘  └──────────────────┘

 ⚡ Thứ tự thực thi trong mỗi vòng loop:
 ┌─────────────────────────────────────────────┐
 │ 1. Thực thi hết Synchronous code            │
 │ 2. Chạy hết Microtask Queue                 │
 │ 3. Lấy 1 Macrotask → chạy                   │
 │ 4. Chạy hết Microtask Queue (lại!)          │
 │ 5. Render UI (browser)                       │
 │ 6. Quay lại bước 3                           │
 └─────────────────────────────────────────────┘
```

```javascript
console.log('1');                          // sync
setTimeout(() => console.log('2'), 0);     // macrotask
Promise.resolve().then(() => console.log('3'));  // microtask
queueMicrotask(() => console.log('4'));    // microtask
console.log('5');                          // sync

// Output: 1, 5, 3, 4, 2
// Giải thích: Sync → Microtask → Macrotask
```

---

### 1.2. Closure là gì? Cho ví dụ thực tế

**Trả lời:**
Closure là một hàm có thể truy cập biến từ scope bên ngoài ngay cả khi hàm bên ngoài đã return.

```
┌─ Global Scope ─────────────────────────┐
│ function createCounter() {             │
│   ┌─ createCounter Scope ────────────┐ │
│   │ let count = 0;  ← biến "đóng"   │ │
│   │                                  │ │
│   │ return {                         │ │
│   │   ┌─ Closure ─────────────────┐  │ │
│   │   │ increment: () => ++count  │  │ │
│   │   │ getCount: () => count     │  │ │
│   │   │ ↑ vẫn truy cập count!    │  │ │
│   │   └───────────────────────────┘  │ │
│   └──────────────────────────────────┘ │
└────────────────────────────────────────┘
```

```javascript
function createCounter() {
  let count = 0; // ← biến private, không thể truy cập từ ngoài
  return {
    increment: () => ++count,
    decrement: () => --count,
    getCount: () => count
  };
}

const counter = createCounter();
counter.increment(); // 1
counter.increment(); // 2
counter.getCount();  // 2
// counter.count → undefined (đã đóng gói!)
```

**Ứng dụng thực tế:**
- Module pattern (encapsulation)
- Memoization / Caching
- Partial application / Currying
- Event handlers giữ trạng thái
- React useState hooks (bên trong dùng closure)

---

### 1.3. `this` keyword hoạt động thế nào?

```
┌──────────────────────────────────────────────────────┐
│                    THIS KEYWORD                       │
├──────────────────┬───────────────────────────────────┤
│ Context          │ this refers to                    │
├──────────────────┼───────────────────────────────────┤
│ Global scope     │ window (browser) / global (Node)  │
│ Object method    │ Object gọi method                 │
│ Arrow function   │ Kế thừa this từ enclosing scope   │
│ new keyword      │ Instance mới được tạo             │
│ call/apply/bind  │ Object được truyền vào            │
│ Event handler    │ Element nhận event (DOM)           │
│ Class method     │ Instance của class                 │
└──────────────────┴───────────────────────────────────┘
```

---

## 2. 🧠 Câu hỏi trắc nghiệm "hại não" (từ Lydia Hallie)

### Q1. Output là gì?

```javascript
function sayHi() {
  console.log(name);
  console.log(age);
  var name = 'Lydia';
  let age = 21;
}
sayHi();
```

<details><summary>Đáp án</summary>

**D: `undefined` và `ReferenceError`**

- `var name` được hoisted → `undefined` trước khi gán
- `let age` cũng hoisted nhưng nằm trong **Temporal Dead Zone** (TDZ) → `ReferenceError`

</details>

---

### Q2. Output là gì?

```javascript
for (var i = 0; i < 3; i++) {
  setTimeout(() => console.log(i), 1);
}

for (let i = 0; i < 3; i++) {
  setTimeout(() => console.log(i), 1);
}
```

<details><summary>Đáp án</summary>

**C: `3 3 3` và `0 1 2`**

- `var` → global scope, khi setTimeout chạy thì i đã = 3
- `let` → block scope, mỗi iteration có i riêng

</details>

---

### Q3. Output là gì?

```javascript
const shape = {
  radius: 10,
  diameter() {
    return this.radius * 2;
  },
  perimeter: () => 2 * Math.PI * this.radius,
};

console.log(shape.diameter());
console.log(shape.perimeter());
```

<details><summary>Đáp án</summary>

**B: `20` và `NaN`**

- `diameter()` là regular function → `this` = shape → `10 * 2 = 20`
- `perimeter` là arrow function → `this` kế thừa từ enclosing scope (global) → `this.radius = undefined` → `2 * Math.PI * undefined = NaN`

**Bài học:** Không dùng arrow function cho object methods khi cần `this`!

</details>

---

### Q4. Output là gì?

```javascript
let a = 3;
let b = new Number(3);
let c = 3;

console.log(a == b);
console.log(a === b);
console.log(b === c);
```

<details><summary>Đáp án</summary>

**C: `true false false`**

- `==` chỉ so value → 3 == 3 → `true`
- `===` so cả type → number !== object → `false`
- `new Number(3)` tạo object, không phải primitive number

</details>

---

### Q5. Output là gì?

```javascript
const obj = { 1: 'a', 2: 'b', 3: 'c' };
const set = new Set([1, 2, 3, 4, 5]);

obj.hasOwnProperty('1');  // ?
obj.hasOwnProperty(1);    // ?
set.has('1');              // ?
set.has(1);                // ?
```

<details><summary>Đáp án</summary>

- `obj.hasOwnProperty('1')` → **true** (object keys đều là strings)
- `obj.hasOwnProperty(1)` → **true** (1 converts to '1')
- `set.has('1')` → **false** (Set không convert types)
- `set.has(1)` → **true**

</details>

---

### Q6. Output là gì?

```javascript
const person = { name: 'Lydia' };
Object.freeze(person);
person.name = 'Tuấn';
console.log(person.name);
```

<details><summary>Đáp án</summary>

**`"Lydia"`** - `Object.freeze` ngăn modify properties (shallow freeze, no error in non-strict mode)

</details>

---

### Q7. Output là gì?

```javascript
// Promise execution order
const promise = new Promise((resolve, reject) => {
  console.log(1);
  setTimeout(() => { console.log("timerStart"); resolve("success"); console.log("timerEnd"); }, 0);
  console.log(2);
});

promise.then((res) => { console.log(res); });
console.log(4);
```

<details><summary>Đáp án</summary>

Output: `1, 2, 4, timerStart, timerEnd, success`

- Promise constructor runs synchronously: `1, 2`
- `console.log(4)` runs: `4`
- setTimeout callback runs: `timerStart, timerEnd`
- resolve triggers `.then`: `success`

</details>

---

## 3. Prototype Chain

```
┌───────────────────────────────────────────────┐
│              PROTOTYPE CHAIN                   │
│                                               │
│  myDog                                        │
│  ├── name: "Rex"         (own property)       │
│  ├── [[Prototype]] ──► Dog.prototype          │
│  │                       ├── bark()           │
│  │                       ├── [[Prototype]] ──►│
│  │                                    Object. │
│  │                                  prototype │
│  │                                    ├── toString()
│  │                                    ├── hasOwnProperty()
│  │                                    ├── [[Prototype]] ──► null
│  │                                                          ↑
│  │                                              End of chain│
│  └────────────────────────────────────────────┘             │
└───────────────────────────────────────────────────────────┘
```

---

## 4. TypeScript

### 4.1. Interface vs Type

```typescript
// Interface - shape, extend, merge
interface User { name: string; age: number; }
interface User { email: string; } // ✅ Declaration merging
interface Admin extends User { role: string; }

// Type - unions, intersections, utilities
type Status = 'active' | 'inactive';           // Union
type UserWithRole = User & { role: string };   // Intersection
type ReadonlyUser = Readonly<User>;            // Mapped type
```

### 4.2. Utility Types Cheat Sheet

```typescript
Partial<T>      // Tất cả fields optional
Required<T>     // Tất cả fields required
Pick<T, K>      // Chọn fields K từ T
Omit<T, K>      // Bỏ fields K khỏi T
Record<K, V>    // Object với key K, value V
Readonly<T>     // Tất cả fields readonly
ReturnType<F>   // Return type của function F
Parameters<F>   // Parameter types của function F
Exclude<T, U>   // Loại U khỏi union T
Extract<T, U>   // Lấy phần chung T ∩ U
NonNullable<T>  // Remove null & undefined
```

### 4.3. Generics Advanced

```typescript
// Constraint + keyof
function getProperty<T, K extends keyof T>(obj: T, key: K): T[K] {
  return obj[key];
}

// Conditional types
type IsString<T> = T extends string ? 'yes' : 'no';

// Infer keyword
type ReturnOf<T> = T extends (...args: any[]) => infer R ? R : never;

// Mapped types
type Nullable<T> = { [K in keyof T]: T[K] | null };
```
