# @panel/sdk

Thin Node SDK for panel operator APIs (Node 20+, ESM + CJS).

```ts
import { PanelClient } from '@panel/sdk';

const panel = new PanelClient({
  baseUrl: 'https://panel.example.com',
  siteKey: process.env.PANEL_SITE_KEY!,
  siteSecret: process.env.PANEL_SITE_SECRET!,
  scrubberSecret: process.env.SCRUBBER_JWT_SECRET, // required when site_key enforces scrubber attestation
  scrubberUrl: process.env.SCRUBBER_URL,            // optional; used by scrub()
});
```

## Methods

### `verify(token)`

POST `/api/verify`.

```ts
const verify = await panel.verify('token-from-widget');
if (!verify.ok) {
  console.log('verify failed', verify.error);
}
```

### `ingestUnit(input, opts?)`

POST `/api/units/ingest` with `X-Panel-Site-Key` + `X-Panel-Ingest-Sig` HMAC over the exact request body bytes.

```ts
const unit = await panel.ingestUnit({
  type: 'process_output_rating',
  payload: {
    passage: 'Agent answer text',
    source_agent: 'my-agent',
  },
});

console.log(unit.id, unit.unit_ids);
```

### `ingestTrace(input)`

POST `/api/v1/traces` with signed body and optional scrubber attestation JWT.

```ts
const trace = await panel.ingestTrace({
  sourceAgent: 'my-agent',
  blob: {
    session_id: 's1',
    messages: [{ role: 'user', content: 'hello' }],
  },
});

console.log(trace.trace_id, trace.unit_ids, trace.structural_count);
```

### `getTrace(traceId)`

GET `/api/v1/traces/[id]` for polling async traces.

```ts
const status = await panel.getTrace('tr_abc123');
console.log(status.status, status.result_json);
```

### `submitJudgment(input)`

POST `/api/judgments` with the same operator auth headers.

```ts
const judgment = await panel.submitJudgment({
  unit_id: 'u_ing_123',
  rater_id: 'operator-rater',
  choice: 'A',
  latency_ms: 3100,
  confidence: 0.91,
});

console.log(judgment.ok, judgment.jti);
```

### `scrub(text)`

POST `${scrubberUrl}/v1/scrub`.

```ts
const scrub = await panel.scrub('email me at person@example.com');
console.log(scrub.scrubbed, scrub.mapping_id);
```
