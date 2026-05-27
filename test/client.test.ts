import { createHash, createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PanelClient } from '../src/index';

type SeenRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Buffer;
};

function makeFetch(handler: (req: SeenRequest) => { status: number; body: unknown; headers?: Record<string, string> }): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers: Record<string, string> = {};
    if (init?.headers instanceof Headers) {
      init.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    } else if (Array.isArray(init?.headers)) {
      for (const [key, value] of init.headers) headers[String(key).toLowerCase()] = String(value);
    } else if (init?.headers) {
      for (const [key, value] of Object.entries(init.headers as Record<string, string>)) headers[key.toLowerCase()] = value;
    }

    let body = Buffer.alloc(0);
    if (typeof init?.body === 'string') body = Buffer.from(init.body);
    if (init?.body instanceof Buffer) body = init.body;
    if (init?.body instanceof Uint8Array) body = Buffer.from(init.body);

    const out = handler({ url, method: init?.method ?? 'GET', headers, body });
    return new Response(JSON.stringify(out.body), {
      status: out.status,
      headers: { 'content-type': 'application/json', ...(out.headers ?? {}) },
    });
  }) as typeof fetch;
}

test('verify posts token to /api/verify', async () => {
  const f = makeFetch(({ url, body }) => {
    assert.equal(url, 'https://panel.test/api/verify');
    const parsed = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
    assert.equal(parsed.token, 'tok_1');
    return { status: 200, body: { ok: true, payload: { jti: 'j1' } } };
  });
  const client = new PanelClient({ baseUrl: 'https://panel.test', siteKey: 'pk', siteSecret: 'sec', fetch: f });
  const result = await client.verify('tok_1');
  assert.equal(result.ok, true);
});

test('ingestUnit signs exact body bytes with HMAC', async () => {
  let seenSig = '';
  let seenBody = Buffer.alloc(0);
  const f = makeFetch(({ headers, body }) => {
    seenSig = headers['x-panel-ingest-sig'];
    seenBody = body;
    return { status: 200, body: { ids: ['u_ing_1'] } };
  });
  const client = new PanelClient({ baseUrl: 'https://panel.test', siteKey: 'pk_test', siteSecret: 'site-secret', fetch: f });
  const payload = { type: 'process_output_rating' as const, payload: { passage: 'hello world' } };
  const out = await client.ingestUnit(payload);
  assert.equal(out.id, 'u_ing_1');

  const expected = createHmac('sha256', 'site-secret').update(seenBody).digest('hex');
  assert.equal(seenSig, expected);
});

test('ingestTrace sends optional scrubber attestation jwt', async () => {
  let attestation = '';
  let rawBody = Buffer.alloc(0);
  const f = makeFetch(({ headers, body, url }) => {
    assert.equal(url, 'https://panel.test/api/v1/traces');
    attestation = headers['x-scrubber-attestation'];
    rawBody = body;
    return { status: 200, body: { trace_id: 'tr_1', unit_ids: ['u1'], structural_count: 1, llm_count: 2, skipped_count: 0 } };
  });

  const client = new PanelClient({
    baseUrl: 'https://panel.test',
    siteKey: 'pk',
    siteSecret: 'sec',
    scrubberSecret: 'scrub-secret',
    fetch: f,
  });
  const out = await client.ingestTrace({ sourceAgent: 'sdk-test', blob: { messages: [] } });
  assert.equal(out.trace_id, 'tr_1');
  assert.equal(out.structural_count, 1);
  assert.equal(attestation.split('.').length, 3);
  const payloadPart = attestation.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const jwtPayload = JSON.parse(Buffer.from(payloadPart, 'base64').toString('utf8')) as Record<string, unknown>;
  const outputHash = createHash('sha256').update(rawBody).digest('hex');
  assert.equal(jwtPayload.output_hash, outputHash);
});

test('getTrace uses GET /api/v1/traces/[id]', async () => {
  const f = makeFetch(({ url, method }) => {
    assert.equal(method, 'GET');
    assert.equal(url, 'https://panel.test/api/v1/traces/tr_abc');
    return { status: 200, body: { trace_id: 'tr_abc', status: 'pending' } };
  });
  const client = new PanelClient({ baseUrl: 'https://panel.test', siteKey: 'pk', siteSecret: 'sec', fetch: f });
  const out = await client.getTrace('tr_abc');
  assert.equal(out.trace_id, 'tr_abc');
});

test('submitJudgment returns ok+jti mapped from token', async () => {
  const f = makeFetch(({ url }) => {
    assert.equal(url, 'https://panel.test/api/judgments');
    return { status: 200, body: { ok: true, token: 'jti_token_1' } };
  });
  const client = new PanelClient({ baseUrl: 'https://panel.test', siteKey: 'pk', siteSecret: 'sec', fetch: f });
  const out = await client.submitJudgment({ unit_id: 'u1', rater_id: 'r1', choice: 'A', latency_ms: 3000 });
  assert.equal(out.ok, true);
  assert.equal(out.jti, 'jti_token_1');
});

test('scrub posts to scrubber /v1/scrub', async () => {
  const f = makeFetch(({ url, body }) => {
    assert.equal(url, 'https://scrubber.test/v1/scrub');
    const req = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
    assert.equal(req.text, 'my-email is x@y.com');
    return { status: 200, body: { scrubbed: 'my-email is <email>', mapping_id: 'm1' } };
  });
  const client = new PanelClient({
    baseUrl: 'https://panel.test',
    siteKey: 'pk',
    siteSecret: 'sec',
    scrubberUrl: 'https://scrubber.test',
    fetch: f,
  });
  const out = await client.scrub('my-email is x@y.com');
  assert.equal(out.scrubbed, 'my-email is <email>');
  assert.equal(out.mapping_id, 'm1');
});
