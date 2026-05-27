import { PanelRateLimitError } from './errors';

const RETRY_DELAYS_MS = [500, 1500, 3500];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterSeconds(res: Response): number {
  const hdr = res.headers.get('retry-after');
  const parsed = Number(hdr ?? '0');
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return 1;
}

export async function withRetry<T>(
  maxRetries: number,
  operation: () => Promise<T>,
  shouldRetry: (error: unknown, attempt: number) => { retry: boolean; delayMs: number } | null,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await operation();
    } catch (error) {
      const decision = shouldRetry(error, attempt);
      if (!decision || !decision.retry || attempt >= maxRetries) {
        throw error;
      }
      await sleep(decision.delayMs);
      attempt += 1;
    }
  }
}

export function retryDecision(error: unknown, attempt: number): { retry: boolean; delayMs: number } | null {
  if (error instanceof PanelRateLimitError) {
    return { retry: true, delayMs: Math.min(30, error.retryAfterSeconds) * 1000 };
  }

  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof (error as { status: unknown }).status === 'number'
  ) {
    const status = (error as { status: number }).status;
    if (status >= 500 && status <= 599) {
      const delayMs = RETRY_DELAYS_MS[Math.min(2, Math.max(0, attempt))];
      return { retry: true, delayMs };
    }
  }
  return null;
}

export function rateLimitErrorFromResponse(res: Response, body: unknown): PanelRateLimitError {
  const retryAfterSeconds = parseRetryAfterSeconds(res);
  const scope =
    typeof body === 'object' && body !== null && 'scope' in body && typeof (body as { scope: unknown }).scope === 'string'
      ? (body as { scope: string }).scope
      : undefined;
  return new PanelRateLimitError(res.status, body, retryAfterSeconds, scope);
}
