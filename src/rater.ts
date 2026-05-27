import { PanelError } from './errors';
import { rateLimitErrorFromResponse, retryDecision, withRetry } from './retry';
import type { PanelOptions } from './types';

function url(base: string, path: string): string {
  return base.replace(/\/+$/g, '') + path;
}

async function parseJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text };
  }
}

export class RaterClient {
  private readonly f: typeof fetch;
  private readonly opts: PanelOptions;

  constructor(opts: PanelOptions) {
    this.opts = opts;
    this.f = opts.fetch ?? fetch;
  }

  async nextUnit(pool: 'public' | 'technical' = 'public', raterId = 'anon'): Promise<unknown> {
    const params = new URLSearchParams({ pool, rater_id: raterId });
    return this.request('GET', `/api/units/next?${params.toString()}`);
  }

  async submitJudgment(unitId: string, choice: string, raterId = 'anon'): Promise<unknown> {
    return this.request('POST', '/api/judgments', {
      unit_id: unitId,
      choice,
      rater_id: raterId,
      latency_ms: 2600,
    });
  }

  private async request(method: 'GET' | 'POST', path: string, bodyObj?: unknown): Promise<unknown> {
    const timeoutSeconds = this.opts.timeoutSeconds ?? 10;
    const maxRetries = this.opts.maxRetries ?? 3;
    const timeoutMs = timeoutSeconds * 1000;

    const operation = async () => {
      const res = await this.f(url(this.opts.baseUrl, path), {
        method,
        headers: {
          'content-type': 'application/json',
          'x-panel-site-key': this.opts.siteKey,
        },
        body: bodyObj ? JSON.stringify(bodyObj) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const data = await parseJson(res);
      if (!res.ok) {
        if (res.status === 429) {
          throw rateLimitErrorFromResponse(res, data);
        }
        throw new PanelError(`panel ${res.status}`, res.status, data);
      }
      return data;
    };

    return withRetry(maxRetries, operation, retryDecision);
  }
}
