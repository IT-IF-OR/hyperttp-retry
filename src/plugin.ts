import type {
  IHyperCore,
  HyperPlugin,
  SendRequest,
  UniversalResponse,
  HyperClientOptions,
  RetryOptions,
} from "@hyperttp/types";

/**
 * @ru Описывает контекст решения о повторной отправке запроса.
 * @en Describes the context used to decide whether a request should be retried.
 */
export interface RetryDecision {
  /**
   * @ru Содержит исходный запрос, который может быть повторён.
   * @en Contains the original request that may be retried.
   */
  request: SendRequest;
  /**
   * @ru Указывает порядковый номер повторной попытки, начиная с единицы.
   * @en Specifies the one-based retry number.
   */
  attempt: number;
  /**
   * @ru Содержит ответ, вызвавший решение о повторе, если запрос завершился ответом.
   * @en Contains the response that triggered the decision when the request completed with a response.
   */
  response?: UniversalResponse;
  /**
   * @ru Содержит ошибку, вызвавшую решение о повторе, если отправка завершилась исключением.
   * @en Contains the error that triggered the decision when sending threw.
   */
  error?: unknown;
}

declare module "@hyperttp/types" {
  interface RetryOptions {
    enabled?: boolean;
    /**
     * @ru Ограничивает общее время повторов, включая отправки и задержки, не прерывая активную отправку.
     * @en Limits total retry time, including sends and delays, without interrupting an active send.
     */
    maxElapsedMs?: number;
    /**
     * @ru Задаёт явную политику для других методов и протоколов; безопасность повторного чтения тела всё равно проверяется.
     * @en Defines an explicit policy for other methods and protocols; body replay safety is still enforced.
     */
    shouldRetry?: (decision: RetryDecision) => boolean | Promise<boolean>;
  }
}

const installed = new WeakSet<IHyperCore>();
const retryStatuses = new Set([429, 500, 502, 503, 504]);
const networkCodes = new Set(["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EPIPE", "EAI_AGAIN"]);

/**
 * @ru Извлекает объект входных данных из универсального запроса.
 * @en Extracts the input object from a universal request.
 * @param request - Request whose input is read.
 * @returns A record containing input values, or an empty record.
 */
function input(request: SendRequest): Record<string, unknown> {
  return request.input && typeof request.input === "object"
    ? (request.input as Record<string, unknown>)
    : {};
}

/**
 * @ru Проверяет, можно ли безопасно отправить тело запроса повторно.
 * @en Determines whether a request body can be safely sent again.
 * @param request - Request to inspect.
 * @returns True when the body is replayable.
 */
function replayable(request: SendRequest): boolean {
  const body = input(request).body;
  if (
    body == null ||
    typeof body === "string" ||
    typeof body === "number" ||
    typeof body === "boolean"
  )
    return true;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
  if (typeof Blob !== "undefined" && body instanceof Blob) return true;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return true;
  if (typeof body !== "object") return false;
  if (
    "getReader" in body ||
    "pipe" in body ||
    Symbol.asyncIterator in body ||
    (Symbol.iterator in body && !Array.isArray(body))
  )
    return false;
  const prototype = Object.getPrototypeOf(body);
  return Array.isArray(body) || prototype === Object.prototype || prototype === null;
}

/**
 * @ru Вычисляет стандартное решение о повторе для REST-запроса.
 * @en Evaluates the default retry decision for a REST request.
 * @param decision - Current retry decision context.
 * @returns True when the default policy allows another attempt.
 */
function defaultDecision(decision: RetryDecision): boolean {
  if (decision.request.protocol !== "rest" || input(decision.request).stream === true) return false;
  const method = input(decision.request).method;
  if (
    typeof method !== "string" ||
    !["GET", "HEAD", "OPTIONS", "PUT", "DELETE"].includes(method.toUpperCase())
  )
    return false;
  if (decision.response) return retryStatuses.has(decision.response.status);
  const error = decision.error;
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; status?: number; statusCode?: number; name?: string };
  if (e.name === "AbortError") return false;
  return networkCodes.has(e.code ?? "") || retryStatuses.has(e.status ?? e.statusCode ?? 0);
}

/**
 * @ru Разбирает значение заголовка Retry-After в миллисекундах.
 * @en Parses a Retry-After header value into milliseconds.
 * @param response - Response that may contain the header.
 * @returns The requested delay in milliseconds, if valid.
 */
function retryAfter(response?: UniversalResponse): number | undefined {
  const entry = Object.entries(response?.headers ?? {}).find(
    ([name]) => name.toLowerCase() === "retry-after",
  );
  const value = entry?.[1];
  const text = Array.isArray(value) ? value[0] : value;
  if (!text?.trim()) return;
  if (/^\d+$/.test(text.trim())) return Number(text) * 1000;
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

/**
 * @ru Ожидает задержку с поддержкой отмены через сигнал.
 * @en Waits for a delay while supporting signal-based cancellation.
 * @param ms - Delay duration in milliseconds.
 * @param signal - Optional signal that cancels the delay.
 * @returns A promise that resolves after the delay.
 * @throws If the signal is aborted before or during the delay.
 */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", abort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/**
 * @ru Устанавливает оболочку повторных попыток на Core, если она ещё не установлена.
 * @en Installs the retry wrapper on a Core when it has not already been installed.
 * @param client - Core whose send method will be wrapped.
 * @param options - Retry policy and delay options.
 * @param config - Client configuration used for optional retry logging.
 * @returns The supplied Core instance.
 * @throws {TypeError} If retry limits are invalid.
 */
export function withRetry(
  client: IHyperCore,
  options: RetryOptions = {},
  config?: HyperClientOptions,
): IHyperCore {
  if (options.enabled === false || installed.has(client)) return client;
  const {
    maxRetries = 3,
    baseDelay = 100,
    maxDelay = 5000,
    jitter = true,
    maxElapsedMs = 30_000,
  } = options;
  if (
    !Number.isSafeInteger(maxRetries) ||
    maxRetries < 0 ||
    ![baseDelay, maxDelay, maxElapsedMs].every((value) => Number.isFinite(value) && value >= 0) ||
    maxDelay > 2_147_483_647
  ) {
    throw new TypeError("Invalid retry limits");
  }
  const next = client.send.bind(client);
  if (maxRetries === 0) {
    const sendOnce = async (request: SendRequest): Promise<UniversalResponse> => {
      const signal = request.signal ?? (input(request).signal as AbortSignal | undefined);
      signal?.throwIfAborted();
      // Keep the await boundary and rejection contract of the retrying wrapper.
      return await next(request);
    };
    client.send = sendOnce as IHyperCore["send"];
    installed.add(client);
    return client;
  }
  // The implementation is output-agnostic; retain both public send overloads.
  const send = async (request: SendRequest): Promise<UniversalResponse> => {
    const start = performance.now();
    const signal = request.signal ?? (input(request).signal as AbortSignal | undefined);
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      let response: UniversalResponse | undefined;
      let error: unknown;
      let failed = false;
      try {
        response = await next(request);
      } catch (caught) {
        error = caught;
        failed = true;
      }
      const finish = (): UniversalResponse => {
        if (failed) throw error;
        return response!;
      };
      if (attempt >= maxRetries || !replayable(request)) return finish();
      signal?.throwIfAborted();
      if (
        !(await (options.shouldRetry ?? defaultDecision)({
          request,
          response,
          error,
          attempt: attempt + 1,
        }))
      )
        return finish();
      const serverDelay = retryAfter(response);
      // Never shorten Retry-After. Decline retry if it exceeds our delay/budget limits.
      if (serverDelay !== undefined && serverDelay > maxDelay) return finish();
      const backoff = Math.min(baseDelay * 2 ** attempt, maxDelay);
      const delay = Math.max(serverDelay ?? 0, jitter ? Math.random() * backoff : backoff);
      if (performance.now() - start + delay >= maxElapsedMs) return finish();
      if (config?.verbose)
        config.logger?.(
          "warn",
          `Request failed. Retrying attempt ${attempt + 1}/${maxRetries} after ${delay.toFixed(0)}ms`,
        );
      await wait(delay, signal);
      if (performance.now() - start >= maxElapsedMs) return finish();
    }
  };
  client.send = send as IHyperCore["send"];
  installed.add(client);
  return client;
}

/**
 * @ru Создаёт независимый плагин с настройкой повторных попыток для одного Core.
 * @en Creates an independent setup-bearing retry plugin for one Core.
 * @returns A retry plugin that wraps the configured Core send method.
 */
export function createRetryPlugin(): HyperPlugin {
  return {
    name: "hyperttp-retry",
    phase: "CONTROL",
    enabled: (config) => config.retry?.enabled !== false,
    setup: ({ core, config }) => {
      withRetry(core, config.retry ?? {}, config);
    },
  };
}

/**
 * @ru Предоставляет устаревший общий экземпляр плагина повторных попыток.
 * @en Provides the deprecated shared retry plugin instance.
 * @deprecated Use createRetryPlugin() for independent Core instances.
 */
export const RetryPlugin: HyperPlugin = createRetryPlugin();
