// @panel/sdk — thin client for the panel HTTP api.
// see github.com/UltraInstinct0x/panel for the server.
import { createHash, createHmac, randomBytes } from 'node:crypto';

export interface PanelOptions {
  baseUrl: string;            // e.g. https://panel.example.com
  siteKey: string;            // pk_live_xxx
  siteSecret: string;         // PANEL_INGEST_SECRET_<UPPER_KEY>
  scrubberSecret?: string;    // required for third-party keys (scrubber_required=1)
  engineVersion?: string;     // attestation field; default '0.2.0'
  fetch?: typeof fetch;       // override for tests
}

export interface IngestUnitInput {
  type: string;               // 'step_validity' | 'hallucination_flag' | ...
  pool?: 'public' | 'expert';
  payload: Record<string, unknown>;
}

export interface IngestTraceInput {
  traceId: string;
  sourceAgent: string;        // 'hermes' | 'opencode' | 'img-app' | ...
  blob: Record<string, unknown>;
}

export interface VerifyResult {
  ok: boolean;
  trust?: number;             // 0..1
  tier_used?: 'C0' | 'C1' | 'C2' | 'C3';
  unit_ids?: string[];
  reason?: string;
}

export class PanelClient {
  private f: typeof fetch;
  constructor(private opts: PanelOptions) {
    this.f = opts.fetch ?? fetch;
  }

  async ingestUnit(input: IngestUnitInput): Promise<{ id: string }> {
    const body = JSON.stringify(input);
    const res = await this.f(url(this.opts.baseUrl, '/api/units/ingest'), {
      method: 'POST',
      headers: this.headers(body),
      body,
    });
    return await ok<{ id: string }>(res);
  }

  async ingestTrace(input: IngestTraceInput): Promise<{ trace_id: string; units_emitted: number }> {
    const body = JSON.stringify({
      trace_id: input.traceId,
      source_agent: input.sourceAgent,
      blob: input.blob,
    });
    const res = await this.f(url(this.opts.baseUrl, '/api/v1/traces'), {
      method: 'POST',
      headers: this.headers(body),
      body,
    });
    return await ok<{ trace_id: string; units_emitted: number }>(res);
  }

  async verifyToken(token: string): Promise<VerifyResult> {
    const body = JSON.stringify({ token, site_key: this.opts.siteKey });
    const res = await this.f(url(this.opts.baseUrl, '/v1/verify'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    return await ok<VerifyResult>(res);
  }

  async fetchUnit(id: string): Promise<unknown> {
    const res = await this.f(url(this.opts.baseUrl, `/api/units/${encodeURIComponent(id)}`));
    return await ok(res);
  }

  async fetchTrace(traceId: string): Promise<unknown> {
    const res = await this.f(url(this.opts.baseUrl, `/api/v1/traces/${encodeURIComponent(traceId)}`));
    return await ok(res);
  }

  // --- internals -------------------------------------------------
  private headers(body: string): Record<string, string> {
    const h: Record<string, string> = {
      'content-type': 'application/json',
      'x-panel-site-key': this.opts.siteKey,
      'x-panel-ingest-sig': hmacHex(this.opts.siteSecret, body),
    };
    if (this.opts.scrubberSecret) {
      h['x-scrubber-attestation'] = this.attest(body);
    }
    return h;
  }

  private attest(body: string): string {
    const now = Math.floor(Date.now() / 1000);
    return jwtHs256(this.opts.scrubberSecret!, {
      jti: randomBytes(16).toString('hex'),
      iat: now,
      exp: now + 300,
      input_hash: 'x',
      output_hash: sha256Hex(body),
      mode: 'text',
      engine_version: this.opts.engineVersion ?? '0.2.0',
    });
  }
}

// --- helpers ----------------------------------------------------
function url(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path;
}

async function ok<T = unknown>(res: Response): Promise<T> {
  const text = await res.text();
  let json: unknown;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) {
    const err = new Error(`panel ${res.status}: ${text.slice(0, 300)}`) as Error & { status: number; body: unknown };
    err.status = res.status; err.body = json;
    throw err;
  }
  return json as T;
}

function hmacHex(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

function b64u(buf: Buffer | string): string {
  const b = typeof buf === 'string' ? Buffer.from(buf) : buf;
  return b.toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function jwtHs256(secret: string, payload: Record<string, unknown>): string {
  const h = { alg: 'HS256', typ: 'JWT' };
  const si = `${b64u(JSON.stringify(h))}.${b64u(JSON.stringify(payload))}`;
  const sig = b64u(createHmac('sha256', secret).update(si).digest());
  return `${si}.${sig}`;
}
