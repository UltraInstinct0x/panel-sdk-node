import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PanelClient, PanelRateLimitError } from '../src/index';

type SeenRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
};

function makeFetch(
  handler: (req: SeenRequest) => { status: number; body: unknown; headers?: Record<string, string> },
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = (init?.body as string) ?? '';
    const headers: Record<string, string> = {};
    if (init?.headers instanceof Headers) {
      init.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    } else if (Array.isArray(init?.headers)) {
      for (const [key, value] of init.headers) {
        headers[key.toLowerCase()] = value;
      }
    } else if (init?.headers) {
      for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
        headers[key.toLowerCase()] = value;
      }
    }

    const out = handler({ url, method: init?.method ?? 'GET', headers, body });
    return new Response(JSON.stringify(out.body), {
      status: out.status,
      headers: { 'content-type': 'application/json', ...(out.headers ?? {}) },
    });
  }) as typeof fetch;
}

describe('PanelClient server sync v0.2.0', () => {
  const siteKey = 'pk_test_sdk';
  const siteSecret = 'site-secret-abc';

  it('signs ingest body HMAC over exact raw body', async () => {
    let seenSig = '';
    const f = makeFetch(({ headers, body, url }) => {
      expect(url).toBe('https://panel.test/api/units/ingest');
      seenSig = headers['x-panel-ingest-sig'];
      return { status: 200, body: { ok: true, accepted: 1 } };
    });
    const client = new PanelClient({ baseUrl: 'https://panel.test', siteKey, siteSecret, fetch: f });

    const payload = [{ type: 'process_output_rating', passage: 'p' }];
    await client.ingestUnits(payload);

    const raw = JSON.stringify(payload);
    const expected = createHmac('sha256', siteSecret).update(raw).digest('hex');
    expect(seenSig).toBe(expected);
  });

  it('signs score lookup with canonical query string and raw-secret header in raw mode', async () => {
    let seenSig = '';
    let seenRawSecret = '';
    const f = makeFetch(({ headers, url }) => {
      expect(url).toContain('/api/units/score?ref=ext-123');
      seenSig = headers['x-panel-ingest-sig'];
      seenRawSecret = headers['x-panel-ingest-secret'];
      return { status: 200, body: { ok: true, unit_id: 'u_1' } };
    });
    const client = new PanelClient({
      baseUrl: 'https://panel.test',
      siteKey,
      siteSecret,
      siteSecretSource: 'raw',
      fetch: f,
    });

    await client.scoreUnit({ ref: 'ext-123' });

    const canonical = `GET\n/api/units/score\nref=ext-123\nid=\nsite=${siteKey}`;
    const expected = createHmac('sha256', siteSecret).update(canonical).digest('hex');
    expect(seenSig).toBe(expected);
    expect(seenRawSecret).toBe(siteSecret);
  });

  it('creates self-sign scrubber JWT with output_hash matching request body', async () => {
    let attestation = '';
    let body = '';
    const f = makeFetch((req) => {
      attestation = req.headers['x-scrubber-attestation'];
      body = req.body;
      return { status: 200, body: { trace_id: 'tr_1', unit_ids: [], structural_count: 0, llm_count: 0, skipped_count: 0 } };
    });
    const client = new PanelClient({
      baseUrl: 'https://panel.test',
      siteKey,
      siteSecret,
      scrubberMode: 'self-sign',
      scrubberSecret: 'scrubber-secret',
      fetch: f,
    });

    await client.ingestTrace({ sourceAgent: 'sdk-test', blob: { lines: [1, 2] } });
    expect(attestation.split('.').length).toBe(3);
    const payloadB64 = attestation.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64').toString('utf8')) as Record<string, unknown>;
    expect(payload.output_hash).toBe(createHash('sha256').update(body).digest('hex'));
    expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it('ingestTraceAndWait polls until done result', async () => {
    let calls = 0;
    const f = makeFetch((req) => {
      if (req.url.endsWith('/api/v1/traces') && req.method === 'POST') {
        return { status: 202, body: { trace_id: 'tr_wait', status: 'pending', poll: '/v1/traces/tr_wait' } };
      }
      if (req.url.endsWith('/v1/traces/tr_wait')) {
        calls += 1;
        if (calls === 1) return { status: 202, body: { trace_id: 'tr_wait', status: 'pending' } };
        return { status: 200, body: { trace_id: 'tr_wait', status: 'done', unit_ids: ['u_1'], structural_count: 1, llm_count: 0, skipped_count: 0 } };
      }
      return { status: 404, body: { error: 'unexpected' } };
    });
    const client = new PanelClient({ baseUrl: 'https://panel.test', siteKey, siteSecret, fetch: f });

    const out = await client.ingestTraceAndWait({ sourceAgent: 'sdk-test', blob: { x: 1 } }, 5, 0.01);
    expect(out).toMatchObject({ trace_id: 'tr_wait', status: 'done', unit_ids: ['u_1'] });
    expect(calls).toBe(2);
  });

  it('retries on 429 and exposes typed PanelRateLimitError when exhausted', async () => {
    let attempts = 0;
    const f = makeFetch(() => {
      attempts += 1;
      return {
        status: 429,
        body: { error: 'rate_limited', scope: 'site', retry_after_s: 1 },
        headers: { 'retry-after': '0' },
      };
    });
    const client = new PanelClient({ baseUrl: 'https://panel.test', siteKey, siteSecret, maxRetries: 1, fetch: f });

    await expect(client.ingestUnits([{ type: 'process_output_rating', passage: 'a' }])).rejects.toBeInstanceOf(PanelRateLimitError);
    expect(attempts).toBe(2);
  });
});
