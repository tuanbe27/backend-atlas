# NestJS internals

These small programs isolate one Nest behavior at a time. They are not a new lab. Each source is a standalone example with [expected stdout](expected/) and a matching Backend Atlas web lesson.

## Run locally

From this directory, using Node 24:

```sh
npm ci
npm test
# After compilation, run just one example:
node dist/request-lifecycle/order-trace.js
```

`npm test` compiles TypeScript with decorator metadata, then runs a new Node process per example. The runner compares stdout byte for byte (only CRLF becomes LF, including the final newline). A process error, timeout, missing file or different output fails the suite. The timeout is only a deadlock guard, not a performance assertion.

There are 21 named examples and two separate counterparts: `exported` fixes `not-exported`; `without-hooks` is the control for `sigterm-drain`. Linux runs all 23, ten consecutive times in CI. On other platforms only the signal pair is omitted: Windows terminates a child on SIGTERM without invoking the handler. The parent sends the signal only after the child reports an in-flight request, then releases the handler's promise only when the shutdown hook responds. There is no sleep or external endpoint.

## Source → web lesson

| Examples | Lesson and route |
|---|---|
| [order-trace](src/request-lifecycle/order-trace.ts), [binding-order](src/request-lifecycle/binding-order.ts), [filter-catches](src/request-lifecycle/filter-catches.ts) | Request Lifecycle: Middleware → Guards → Interceptors → Pipes → Filters (`/nestjs/request-lifecycle/`) |
| [provider-recipes](src/di-scopes/provider-recipes.ts), [scope-counts](src/di-scopes/scope-counts.ts), [scope-bubbles](src/di-scopes/scope-bubbles.ts) | Providers, Injection Tokens & Scopes (`/nestjs/di-scopes/`) |
| [exported](src/modules/exported.ts), [global-module](src/modules/global-module.ts), [not-exported](src/modules/not-exported.ts) | Modules, Exports & @Global (`/nestjs/modules/`) |
| [for-root-async](src/dynamic-modules/for-root-async.ts), [configurable-builder](src/dynamic-modules/configurable-builder.ts) | Dynamic Modules: forRoot, forRootAsync & ConfigurableModuleBuilder (`/nestjs/dynamic-modules/`) |
| [cycle-fails](src/circular-deps/cycle-fails.ts), [forward-ref](src/circular-deps/forward-ref.ts), [extract-service](src/circular-deps/extract-service.ts) | Circular Dependencies & forwardRef (`/nestjs/circular-deps/`) |
| [roles-decorator](src/reflector-decorators/roles-decorator.ts), [override-vs-merge](src/reflector-decorators/override-vs-merge.ts), [param-decorator](src/reflector-decorators/param-decorator.ts) | Reflector, Metadata & Custom Decorators (`/nestjs/reflector-decorators/`) |
| [hook-order](src/lifecycle-shutdown/hook-order.ts), [sigterm-drain](src/lifecycle-shutdown/sigterm-drain.ts), [without-hooks](src/lifecycle-shutdown/without-hooks.ts) | Lifecycle Hooks & Graceful Shutdown (`/nestjs/lifecycle-shutdown/`) |
| [override-provider](src/testing/override-provider.ts), [use-mocker](src/testing/use-mocker.ts), [e2e-app](src/testing/e2e-app.ts) | Testing Nest Apps: TestingModule, Overrides & E2E (`/nestjs/testing/`) |

The role and profile examples use synthetic, server-side principals on loopback. They illustrate authorization and parameter extraction, not authentication. See [the source notes](docs/sources.md) for the precise scope of each result.
