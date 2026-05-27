import { createHash, createHmac, randomBytes } from 'node:crypto';
import { PanelError } from './errors';
import { rateLimitErrorFromResponse, retryDecision, withRetry } from './retry';
import type { IngestTraceInput, IngestUnitInput, JudgmentInput, PanelOptions, TraceStatus, VerifyResult } from './types';

function url(base: string, path: string): string {
  return base.replace(/\/+$/g, '') + path;
}

function b64url(input: string | Buffer): string {
  const b = typeof input === 'string' ? Buffer.from(input) : input;
  return b.toString('base64').replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_');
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
  #f: typeof fetch;
  #opts: Required<Pick<PanelOptions, 'baseUrl' | 'siteKey' | 'siteSecret' | 'timeoutSeconds' | 'maxRetries'>> & Pick<PanelOptions, 'fetch' | 'scrubberSecret' | 'scrubberUrl' | 'engineVersion'>;

  constructor(opts: PanelOptions) {
    this.#opts = {
      ...opts,
      timeoutSeconds: opts.timeoutSeconds ?? 10,
      maxRetries: opts.maxRetries ?? 3,
    };
    this.#f = opts.fetch ?? fetch;
  }

  async verify(token: string): Promise<VerifyResult> {
    const data = await this.#json('/api/verify', 'POST', { token });
    return data as VerifyResult;
  }

  async ingestUnit(input: IngestUnitInput, opts?: { scrubberText?: string }): Promise<{ id: string; unit_ids?: string[] }> {
    const payload = {
      type: input.type,
      pool: input.pool,
      ...input.payload,
    };
    const data = await this.#signed('/api/units/ingest', payload, opts);
    const obj = data as Record<string, unknown>;
    const ids = Array.isArray(obj.ids) ? obj.ids.map((x) => String(x)) : [];
    return { id: ids[0] ?? String(obj.id ?? ''), unit_ids: ids.length > 0 ? ids : undefined };
  }

  async ingestTrace(input: IngestTraceInput): Promise<{ trace_id: string; unit_ids?: string[]; structural_count: number; llm_count: number; skipped_count: number }> {
    const payload = {
      trace_id: input.traceId,
      source_agent: input.sourceAgent,
      blob: input.blob,
    };
    const data = await this.#signed('/api/v1/traces', payload);
    const obj = data as Record<string, unknown>;
    return {
      trace_id: String(obj.trace_id),
      unit_ids: Array.isArray(obj.unit_ids) ? obj.unit_ids.map((x) => String(x)) : undefined,
      structural_count: Number(obj.structural_count ?? 0),
      llm_count: Number(obj.llm_count ?? 0),
      skipped_count: Number(obj.skipped_count ?? 0),
    };
  }

  async getTrace(traceId: string): Promise<TraceStatus> {
    return (await this.#json(`/api/v1/traces/${encodeURIComponent(traceId)}`, 'GET')) as TraceStatus;
  }

  async submitJudgment(input: JudgmentInput): Promise<{ ok: true; jti: string }> {
    const data = await this.#signed('/api/judgments', input);
    const obj = data as Record<string, unknown>;
    return { ok: true, jti: String(obj.token ?? obj.jti ?? '') };
  }

  async scrub(text: string): Promise<{ scrubbed: string; mapping_id?: string }> {
    if (!this.#opts.scrubberUrl) {
      throw new PanelError('scrubberUrl is required for scrub()', 400, {});
    }
    const data = await this.#rawJson(new URL('/v1/scrub', this.#opts.scrubberUrl).toString(), 'POST', { text });
    const obj = data as Record<string, unknown>;
    return {
      scrubbed: String(obj.scrubbed ?? obj.text ?? ''),
      mapping_id: typeof obj.mapping_id === 'string' ? obj.mapping_id : undefined,
    };
  }

  #sign(body: Buffer): string {
    return createHmac('sha256', this.#opts.siteSecret).update(body).digest('hex');
  }

  #scrubberAttestation(outputHashHex: string): string | null {
    const secret = this.#opts.scrubberSecret;
    if (!secret) return null;
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'HS256', typ: 'JWT' };
    const payload = {
      jti: randomBytes(16).toString('hex'),
      iat: now,
      exp: now + 300,
      input_hash: 'x',
      output_hash: outputHashHex,
      mode: 'text',
      engine_version: this.#opts.engineVersion ?? '0.2.0',
    };
    const si = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    const sig = b64url(createHmac('sha256', secret).update(si).digest());
    return `${si}.${sig}`;
  }

  async #signed(path: string, payload: unknown, opts?: { scrubberText?: string }): Promise<unknown> {
    const body = Buffer.from(JSON.stringify(payload));
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-panel-site-key': this.#opts.siteKey,
      'x-panel-ingest-sig': this.#sign(body),
    };
    const attestation = this.#scrubberAttestation(createHash('sha256').update(body).digest('hex'));
    if (attestation) {
      headers['x-scrubber-attestation'] = attestation;
    }
    if (opts?.scrubberText) {
      headers['x-scrubber-text'] = opts.scrubberText;
    }
    return this.#request(url(this.#opts.baseUrl, path), 'POST', headers, body);
  }

  async #json(path: string, method: 'GET' | 'POST', payload?: unknown): Promise<unknown> {
    const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
    return this.#request(url(this.#opts.baseUrl, path), method, { 'content-type': 'application/json' }, body);
  }

  async #rawJson(targetUrl: string, method: 'GET' | 'POST', payload?: unknown): Promise<unknown> {
    const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
    return this.#request(targetUrl, method, { 'content-type': 'application/json' }, body);
  }

  async #request(targetUrl: string, method: 'GET' | 'POST', headers: Record<string, string>, body?: Buffer): Promise<unknown> {
    const operation = async () => {
      const res = await this.#f(targetUrl, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(this.#opts.timeoutSeconds * 1000),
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

    return withRetry(this.#opts.maxRetries, operation, retryDecision);
  }
}
