import { PanelError } from './errors';
import { rateLimitErrorFromResponse, retryDecision, withRetry } from './retry';
import { buildScrubberHeaders } from './scrubber';
import { canonicalScoreString, hmacHex } from './signing';
import type { IngestTraceInput, PanelOptions, TraceResult, VerifyResult } from './types';

function url(base: string, path: string): string {
  return base.replace(/\/+$/g, '') + path;
}

function defaultedOptions(opts: PanelOptions): Required<Omit<PanelOptions, 'fetch' | 'scrubberSecret' | 'scrubberUrl'>> {
  return {
    baseUrl: opts.baseUrl,
    siteKey: opts.siteKey,
    siteSecret: opts.siteSecret,
    siteSecretSource: opts.siteSecretSource ?? 'env',
    scrubberMode: opts.scrubberMode ?? 'off',
    engineVersion: opts.engineVersion ?? '0.2.0',
    timeoutSeconds: opts.timeoutSeconds ?? 10,
    maxRetries: opts.maxRetries ?? 3,
  };
}

async function parseJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text };
  }
}

export class PanelClient {
  private readonly f: typeof fetch;
  private readonly opts: PanelOptions;

  constructor(opts: PanelOptions) {
    this.opts = opts;
    this.f = opts.fetch ?? fetch;
  }

  async ingestUnit(input: Record<string, unknown> | Record<string, unknown>[]): Promise<unknown> {
    return this.signedJsonRequest('/api/units/ingest', 'POST', input);
  }

  async ingestUnits(input: Record<string, unknown> | Record<string, unknown>[]): Promise<unknown> {
    return this.ingestUnit(input);
  }

  async ingestTrace(input: IngestTraceInput): Promise<TraceResult> {
    const body = {
      trace_id: input.traceId,
      source_agent: input.sourceAgent,
      blob: input.blob,
    };
    const res = (await this.signedJsonRequest('/api/v1/traces', 'POST', body, true)) as {
      status: number;
      data: unknown;
    };
    const data = res.data as Record<string, unknown>;

    if (res.status === 202 || data.status === 'pending') {
      return {
        status: 'pending',
        traceId: String(data.trace_id),
        pollUrl: String(data.poll),
      };
    }

    return {
      status: 'done',
      traceId: String(data.trace_id),
      unitIds: Array.isArray(data.unit_ids) ? (data.unit_ids as string[]) : [],
      structuralCount: Number(data.structural_count ?? 0),
      llmCount: Number(data.llm_count ?? 0),
      skippedCount: Number(data.skipped_count ?? 0),
    };
  }

  async ingestTraceAndWait(
    input: IngestTraceInput,
    maxWaitSeconds = 60,
    pollIntervalSeconds = 1.5,
  ): Promise<Record<string, unknown>> {
    const started = Date.now();
    const first = await this.ingestTrace(input);
    if (first.status === 'done') {
      return {
        trace_id: first.traceId,
        status: 'done',
        unit_ids: first.unitIds,
        structural_count: first.structuralCount,
        llm_count: first.llmCount,
        skipped_count: first.skippedCount,
      };
    }

    for (;;) {
      if (Date.now() - started > maxWaitSeconds * 1000) {
        throw new PanelError('Timed out waiting for trace completion', 408, { traceId: first.traceId });
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalSeconds * 1000));
      const polled = (await this.fetchTraceByPollUrl(first.pollUrl, first.traceId)) as Record<string, unknown>;
      if (polled.status === 'pending') {
        continue;
      }
      return polled;
    }
  }

  async fetchTrace(traceId: string): Promise<unknown> {
    return this.jsonRequest(`/api/v1/traces/${encodeURIComponent(traceId)}`, 'GET');
  }

  async fetchUnit(unitId: string): Promise<unknown> {
    return this.jsonRequest(`/api/units/${encodeURIComponent(unitId)}`, 'GET');
  }

  async scoreUnit(args: { ref?: string; id?: string }): Promise<unknown> {
    const ref = args.ref ?? '';
    const id = args.id ?? '';
    const o = defaultedOptions(this.opts);
    const canonical = canonicalScoreString({ ref, id, siteKey: o.siteKey });
    const query = new URLSearchParams();
    if (ref) query.set('ref', ref);
    if (id) query.set('id', id);
    const headers: Record<string, string> = {
      'x-panel-site-key': o.siteKey,
      'x-panel-ingest-sig': hmacHex(o.siteSecret, canonical),
    };
    if (o.siteSecretSource === 'raw') {
      headers['x-panel-ingest-secret'] = o.siteSecret;
    }
    return this.jsonRequest(`/api/units/score?${query.toString()}`, 'GET', headers);
  }

  async skillReview(input: Record<string, unknown>): Promise<unknown> {
    return this.signedJsonRequest('/api/v1/skill-review', 'POST', input);
  }

  async verifyToken(token: string): Promise<VerifyResult> {
    return (await this.jsonRequest('/v1/verify', 'POST', { 'content-type': 'application/json' }, {
      token,
      site_key: this.opts.siteKey,
    })) as VerifyResult;
  }

  private async signedJsonRequest(path: string, method: 'POST' | 'GET', bodyObj: unknown, includeStatus = false): Promise<unknown | { status: number; data: unknown }> {
    const o = defaultedOptions(this.opts);
    const body = JSON.stringify(bodyObj);
    const timeoutMs = o.timeoutSeconds * 1000;

    const operation = async () => {
      const scrubber = await buildScrubberHeaders({
        opts: this.opts,
        body,
        requestTimeoutMs: timeoutMs,
        f: this.f,
      });
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'x-panel-site-key': o.siteKey,
        'x-panel-ingest-sig': hmacHex(o.siteSecret, scrubber.forwardedBody),
      };
      if (o.siteSecretSource === 'raw') {
        headers['x-panel-ingest-secret'] = o.siteSecret;
      }
      if (scrubber.attestation) {
        headers['x-scrubber-attestation'] = scrubber.attestation;
      }

      const res = await this.f(url(o.baseUrl, path), {
        method,
        headers,
        body: scrubber.forwardedBody,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const data = await parseJson(res);
      if (!res.ok) {
        if (res.status === 429) {
          throw rateLimitErrorFromResponse(res, data);
        }
        throw new PanelError(`panel ${res.status}`, res.status, data);
      }
      return includeStatus ? { status: res.status, data } : data;
    };

    return withRetry(o.maxRetries, operation, retryDecision);
  }

  private async jsonRequest(path: string, method: 'POST' | 'GET', extraHeaders?: Record<string, string>, bodyObj?: unknown): Promise<unknown> {
    const o = defaultedOptions(this.opts);
    const timeoutMs = o.timeoutSeconds * 1000;
    const body = bodyObj === undefined ? undefined : JSON.stringify(bodyObj);

    const operation = async () => {
      const res = await this.f(url(o.baseUrl, path), {
        method,
        headers: extraHeaders,
        body,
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

    return withRetry(o.maxRetries, operation, retryDecision);
  }

  private async fetchTraceByPollUrl(pollUrl: string, fallbackTraceId: string): Promise<unknown> {
    if (!pollUrl) {
      return this.fetchTrace(fallbackTraceId);
    }
    const o = defaultedOptions(this.opts);
    const targetUrl = pollUrl.startsWith('http') ? pollUrl : new URL(pollUrl, o.baseUrl).toString();
    const timeoutMs = o.timeoutSeconds * 1000;
    const operation = async () => {
      const res = await this.f(targetUrl, {
        method: 'GET',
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
    return withRetry(o.maxRetries, operation, retryDecision);
  }
}
