import {
  NOTIFIER_RETRY_ATTEMPTS,
  NOTIFIER_RETRY_BASE_DELAY_MS,
  NOTIFIER_RETRY_BUDGET_MS,
} from '../defaults.js';

/** An HTTP failure from a notifier endpoint. The URL is never included: it is a secret. */
export class NotifierHttpError extends Error {
  constructor(
    readonly channel: string,
    readonly status: number
  ) {
    super(`${channel} webhook responded with HTTP ${status}`);
    this.name = 'NotifierHttpError';
  }

  /** Rate limits and server errors are worth retrying; other client errors are not. */
  get retryable(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

export interface RetryOptions {
  /** Total attempts including the first. Default {@link NOTIFIER_RETRY_ATTEMPTS}. */
  attempts?: number;
  /** Delay before the first retry; doubles each time. Default {@link NOTIFIER_RETRY_BASE_DELAY_MS}. */
  baseDelayMs?: number;
  /** Total time allowed for all attempts. Default {@link NOTIFIER_RETRY_BUDGET_MS}. */
  budgetMs?: number;
  /**
   * Longest a single attempt can take. A retry starts only if its delay plus
   * one attempt still fits in the budget, so the last attempt cannot overrun it.
   */
  attemptTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Run `operation`, retrying transient failures with exponential backoff.
 * Network errors and retryable HTTP statuses are retried; anything else fails at once.
 */
export async function withRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? NOTIFIER_RETRY_ATTEMPTS);
  const baseDelayMs = options.baseDelayMs ?? NOTIFIER_RETRY_BASE_DELAY_MS;
  const budgetMs = options.budgetMs ?? NOTIFIER_RETRY_BUDGET_MS;
  const attemptTimeoutMs = options.attemptTimeoutMs ?? 0;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const deadline = now() + budgetMs;

  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const delay = baseDelayMs * 2 ** (attempt - 1);
      const transient = !(error instanceof NotifierHttpError) || error.retryable;
      if (!transient || attempt >= attempts || now() + delay + attemptTimeoutMs > deadline) {
        throw error;
      }
      await sleep(delay);
      // Timers can fire late; give up rather than start an attempt that cannot finish in time.
      if (now() + attemptTimeoutMs > deadline) {
        throw error;
      }
    }
  }
}
