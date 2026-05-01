import { GeminiApiError } from "@test-evals/llm";

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function withApiRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const maxRetries = options.maxRetries ?? 4;
  const baseDelayMs = options.baseDelayMs ?? 1_000;
  const sleep = options.sleep ?? delay;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      if (!isRetryableApiError(error) || attempt === maxRetries) {
        throw error;
      }

      const retryAfterMs = error instanceof GeminiApiError ? error.retryAfterMs : null;
      const backoffMs = retryAfterMs ?? baseDelayMs * 2 ** attempt;
      await sleep(backoffMs);
    }
  }

  throw lastError;
}

export function isRetryableApiError(error: unknown): boolean {
  return error instanceof GeminiApiError && error.retryable;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}
