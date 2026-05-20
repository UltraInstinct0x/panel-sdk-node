import { describe, it, expect, beforeEach } from 'vitest';
import { createHmac, createHash } from 'node:crypto';
import { PanelClient } from '../src/index';

const SITE_KEY = 'pk_test_sdk';
const SITE_SECRET = 'site-secret-abc';
const SCRUBBER_SECRET = 'scrubber-secret-xyz';

function makeFetch(handler: (req: { url: string; method: string; headers: Record<string, string>; body: string }) => { status: number; body: unknown }) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : (input as URL).toString();
    const body = (init?.body as string) ?? '';
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = init.headers as Record<string, string>;
      for (const k of Object.keys(h)) headers[k.toLowerCase()] = h[k];
    }
    const out = handler({ url, method: init?.method ?? 'GET', headers, body });
    return new Response(JSON.stringify(out.body), {
      status: out.status,
      headers: { 'content-type': 'application/json' },
    });
  };
}

describe('PanelClient', () => {
  it('signs ingest body with HMAC-SHA256 over the raw body', async () => {
    let seenSig = '';
    const f = makeFetch(({ headers, body }) => {
      seenSig = headers['x-panel-ingest-sig'];
      expect(headers['x-panel-site-key']).toBe(SITE_KEY);
      expect(headers['x-scrubber-attestation']).toBeUndefined();
      return { status: 200, body: { id: 'u_123' } };
    });
    const c = new PanelClient({ baseUrl: 'https://p.test', siteKey: SITE_KEY, siteSecret: SITE_SECRET, fetch: f });
    const r = await c.ingestUnit({ type: 'step_validity', payload: { foo: 1 } });
    expect(r.id).toBe('u_123');
    const expected = createHmac('sha256', SITE_SECRET)
      .update(JSON.stringify({ type: 'step_validity', payload: { foo: 1 } }))
      .digest('hex');
    expect(seenSig).toBe(expected);
  });

  it('attaches scrubber JWT when scrubberSecret is set; output_hash matches body sha256', async () => {
    let seenAttest = '';
    let seenBody = '';
    const f = makeFetch(({ headers, body }) => {
      seenAttest = headers['x-scrubber-attestation'];
      seenBody = body;
      return { status: 200, body: { trace_id: 'tr_1', units_emitted: 3 } };
    });
    const c = new PanelClient({ baseUrl: 'https://p.test', siteKey: SITE_KEY, siteSecret: SITE_SECRET, scrubberSecret: SCRUBBER_SECRET, fetch: f });
    const r = await c.ingestTrace({ traceId: 'tr_1', sourceAgent: 'hermes', blob: { messages: [{ role: 'user', content: 'hi' }] } });
    expect(r.units_emitted).toBe(3);
    expect(seenAttest.split('.').length).toBe(3);
    const payloadB64 = seenAttest.split('.')[1];
    const payload = JSON.parse(Buffer.from(payloadB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    expect(payload.output_hash).toBe(createHash('sha256').update(seenBody).digest('hex'));
    expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it('verifyToken posts token+site_key without HMAC headers', async () => {
    const f = makeFetch(({ url, body, headers }) => {
      expect(url).toBe('https://p.test/v1/verify');
      expect(JSON.parse(body)).toEqual({ token: 't.t.t', site_key: SITE_KEY });
      expect(headers['x-panel-ingest-sig']).toBeUndefined();
      return { status: 200, body: { ok: true, trust: 0.82, tier_used: 'C1', unit_ids: ['u_1'] } };
    });
    const c = new PanelClient({ baseUrl: 'https://p.test', siteKey: SITE_KEY, siteSecret: SITE_SECRET, fetch: f });
    const r = await c.verifyToken('t.t.t');
    expect(r).toEqual({ ok: true, trust: 0.82, tier_used: 'C1', unit_ids: ['u_1'] });
  });

  it('throws with status on non-2xx', async () => {
    const f = makeFetch(() => ({ status: 422, body: { error: 'scrubber_attestation_required' } }));
    const c = new PanelClient({ baseUrl: 'https://p.test', siteKey: SITE_KEY, siteSecret: SITE_SECRET, fetch: f });
    await expect(c.ingestUnit({ type: 'x', payload: {} })).rejects.toMatchObject({ status: 422 });
  });

  it('fetchUnit + fetchTrace use GET', async () => {
    let seenMethod = '';
    let seenUrl = '';
    const f = makeFetch(({ method, url }) => { seenMethod = method; seenUrl = url; return { status: 200, body: { id: 'u_x' } }; });
    const c = new PanelClient({ baseUrl: 'https://p.test/', siteKey: SITE_KEY, siteSecret: SITE_SECRET, fetch: f });
    await c.fetchUnit('u_x');
    expect(seenMethod).toBe('GET');
    expect(seenUrl).toBe('https://p.test/api/units/u_x');
    await c.fetchTrace('tr_y');
    expect(seenUrl).toBe('https://p.test/api/v1/traces/tr_y');
  });
});
