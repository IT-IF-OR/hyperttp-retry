# @hyperttp/retry

[English](https://github.com/IT-IF-OR/hyperttp-retry) · [Русский](https://github.com/IT-IF-OR/hyperttp-retry/blob/main/lang/ru/README.md)

Outgoing request retries for HyperCore/HyperClient, with bounded exponential backoff, optional jitter, cancellation, and a conservative replay policy. This is a client policy, not server-side retry or authentication.

## Installation

```bash
npm install @hyperttp/retry
# or
bun add @hyperttp/retry
```

The current peer dependency is `@hyperttp/types` `^0.5.8`. Client examples also require `hyperttp`.

## Registration

```ts
import { HyperClient } from "hyperttp";
import { createRetryPlugin } from "@hyperttp/retry";

const client = new HyperClient({
  builtInPlugins: false,
  retry: { maxRetries: 3, baseDelay: 100, maxDelay: 5000, jitter: true },
  pluginFactories: [createRetryPlugin],
});
```

This example disables automatic built-ins and explicitly installs retries. For a bare Core, `retry` configuration alone does not install the wrapper. The current working-tree `HyperClient`, however, already registers `createRetryPlugin()` in its built-in set: configure `retry` there without registering it twice, or use explicit registration as above. Registration enables retries unless `retry.enabled` is `false`.

Create a fresh plugin per Core. `createRetryPlugin()` returns a `CONTROL`-phase setup plugin; `pluginFactories: [createRetryPlugin]` is preferred when deriving cores. The root export `RetryPlugin` is a deprecated singleton and cannot be reused across independent cores under Core 3 ownership rules.

## Options and defaults

`RetryOptions` is defined in `@hyperttp/types`, not re-exported by this package. Importing this plugin adds `enabled`, `maxElapsedMs`, and `shouldRetry` to that interface. `RetryDecision` is a type-only root export here.

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | Enabled when installed | `false` skips installation; it does not remove an existing wrapper. |
| `maxRetries` | `3` | Retries after the initial send: at most four sends by default. |
| `baseDelay` | `100` ms | Initial exponential-backoff bound. |
| `maxDelay` | `5000` ms | Cap on backoff and accepted server-requested delay. |
| `jitter` | `true` | Full jitter from zero up to the capped backoff bound. |
| `maxElapsedMs` | `30000` ms | Budget including sends, policy evaluation, and waits; not an active-send timeout. |
| `shouldRetry(decision)` | Built-in policy below | Synchronous or asynchronous boolean replacing the default policy. |

`maxRetries` must be a non-negative safe integer. Delay/budget values must be finite and non-negative; `maxDelay` must not exceed `2147483647`. Invalid limits throw `TypeError` at installation. `maxRetries: 0` installs a single-send wrapper that checks cancellation before sending and never calls the retry predicate.

For one-based retry number `n`, the backoff bound is `min(baseDelay * 2 ** (n - 1), maxDelay)`. With jitter disabled, that bound is the backoff delay. A valid `Retry-After` can raise the wait, never shorten it. A retry is declined when its wait would reach or exceed the remaining elapsed budget.

## Default policy and replay safety

- Only REST requests with an explicit GET, HEAD, OPTIONS, PUT, or DELETE method are eligible (method matching ignores case). POST, PATCH, QUERY, and custom protocols are excluded by default.
- Eligible responses have status 429, 500, 502, 503, or 504. Thrown errors qualify through those `status`/`statusCode` values or codes `ECONNRESET`, `ETIMEDOUT`, `ECONNREFUSED`, `EPIPE`, and `EAI_AGAIN`; `AbortError` is excluded by the default policy.
- REST `input.stream === true` is excluded by the default policy. Streaming-response retries require application-specific cleanup and are not supported by default.
- The body guard permits absent/null bodies, strings, numbers, booleans, ArrayBuffer/views, Blob, URLSearchParams, plain objects, and arrays. FormData, streams, and unknown body classes are not replayed, even with a custom predicate.
- Body inspection is shallow and only checks conventional `input.body`. Keep bodies unchanged for the entire operation. Custom protocols with opaque or nested streams must reject replay in their policy; the guard does not establish application-level idempotency.

`Retry-After` lookup is case-insensitive and uses the first array value. Integer seconds and parseable date values are recognized. A server delay above `maxDelay` or outside the elapsed budget prevents retry rather than causing an early retry. The header is read from a returned response, not from a thrown error's nested response. If no retry occurs, the response retains its status or the original thrown value is propagated unchanged.

## Explicit policy

```ts
import { HyperClient } from "hyperttp";
import { createRetryPlugin, type RetryDecision } from "@hyperttp/retry";

const client = new HyperClient({
  builtInPlugins: false,
  pluginFactories: [createRetryPlugin],
  retry: {
    maxRetries: 2,
    shouldRetry: ({ request, response, attempt }: RetryDecision) => {
      const input = request.input;
      return request.protocol === "rest" &&
        input !== null && typeof input === "object" &&
        "method" in input && input.method === "GET" &&
        (!("stream" in input) || input.stream !== true) &&
        response?.status === 503 && attempt <= 2;
    },
  },
});
```

`shouldRetry({ request, attempt, response, error })` **replaces** method/protocol/status defaults. `attempt` is the one-based retry number, not the initial send number. A custom policy may opt into POST or another protocol only when the application ensures replay safety, for example using server-enforced idempotency keys. Body safety, cancellation, retry count, and elapsed-budget checks still apply. Callback failures propagate rather than invoking another retry policy.

## Direct wrapper and lifecycle caveats

`withRetry(core, options?, config?)` wraps `core.send` and returns the same Core. The optional configuration supplies `verbose` and `logger` for retry logging. Installing twice is a no-op: the first installation owns the policy, even if its `maxRetries` is zero. `enabled: false` does not uninstall it.

Each retry re-enters the complete send pipeline, including installed auth, cache, inflight, and response/error hooks. Hooks must support repeated invocation; cache or inflight behavior may mean a send is not a new network exchange.

Cancellation uses `request.signal ?? request.input.signal`; these signals are not combined. It is checked before sends and can interrupt backoff. Active-send cancellation remains the transport/Core's responsibility. The elapsed budget prevents new retries but does not interrupt an active send or an async policy callback; use an AbortSignal for an end-to-end deadline.

With `verbose` logging enabled, retry messages include counts and delay, not URLs or transport error text. Final transport errors are propagated unchanged, so application logging must still redact sensitive information. No latency or success-rate improvement is guaranteed.

## Testing

Install development dependencies with `bun install`. Install Node.js, Bun, and Deno, then provision Chromium once with `bunx playwright install chromium` (CI hosts may also need `bunx playwright install-deps chromium`). Deno runs with full permissions (`-A`) and uses the existing local `node_modules`.

Run the same shared test suite in Node.js, Bun, Deno, and real headless Chromium. The browser config merges the base config without Node polyfills or test exclusions.

```sh
bun run test:node
bun run test:bun
bun run test:deno
bun run test:browser
bun run test:all
```

## License

MIT © dirold2
