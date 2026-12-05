import type { IHyperCore, HyperPlugin, SendRequest, UniversalResponse, HyperClientOptions, RetryOptions } from "@hyperttp/types";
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
/**
 * @ru Устанавливает оболочку повторных попыток на Core, если она ещё не установлена.
 * @en Installs the retry wrapper on a Core when it has not already been installed.
 * @param client - Core whose send method will be wrapped.
 * @param options - Retry policy and delay options.
 * @param config - Client configuration used for optional retry logging.
 * @returns The supplied Core instance.
 * @throws {TypeError} If retry limits are invalid.
 */
export declare function withRetry(client: IHyperCore, options?: RetryOptions, config?: HyperClientOptions): IHyperCore;
/**
 * @ru Создаёт независимый плагин с настройкой повторных попыток для одного Core.
 * @en Creates an independent setup-bearing retry plugin for one Core.
 * @returns A retry plugin that wraps the configured Core send method.
 */
export declare function createRetryPlugin(): HyperPlugin;
/**
 * @ru Предоставляет устаревший общий экземпляр плагина повторных попыток.
 * @en Provides the deprecated shared retry plugin instance.
 * @deprecated Use createRetryPlugin() for independent Core instances.
 */
export declare const RetryPlugin: HyperPlugin;
//# sourceMappingURL=plugin.d.ts.map