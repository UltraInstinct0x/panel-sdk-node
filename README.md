# @panel/sdk

Thin server SDK for the [panel](https://github.com/UltraInstinct0x/panel) HTTP API. Node 20+, ESM + CJS.

```ts
import { PanelClient, PanelRateLimitError, RaterClient } from '@panel/sdk';

const panel = new PanelClient({
  baseUrl: 'https://panel.example.com',
  siteKey: process.env.PANEL_SITE_KEY!,
  siteSecret: process.env.PANEL_SITE_SECRET!,
  siteSecretSource: 'env', // 'raw' sends x-panel-ingest-secret for dual-secret mode
  scrubberMode: 'proxy',   // 'off' | 'self-sign' | 'proxy'
  scrubberUrl: process.env.SCRUBBER_PROXY_URL,
  timeoutSeconds: 10,
  maxRetries: 3,
});

try {
  const trace = await panel.ingestTrace({
    sourceAgent: 'my-agent',
    blob: { messages: [{ role: 'user', content: 'hello' }] },
  });

  if (trace.status === 'pending') {
    const done = await panel.ingestTraceAndWait(
      { sourceAgent: 'my-agent', blob: { messages: [] } },
      60,
      1.5,
    );
    console.log(done);
  }
} catch (err) {
  if (err instanceof PanelRateLimitError) {
    console.log(err.scope, err.retryAfterSeconds);
  }
  throw err;
}

const verify = await panel.verifyToken('token-from-widget');
console.log(verify.ok);

const rater = new RaterClient({
  baseUrl: 'https://panel.example.com',
  siteKey: process.env.PANEL_SITE_KEY!,
  siteSecret: process.env.PANEL_SITE_SECRET!,
});
await rater.nextUnit('public', 'anon');
```

## PanelClient methods

- `ingestUnit(input)`
- `ingestUnits(input)`
- `ingestTrace(input): Promise<TraceResult>`
- `ingestTraceAndWait(input, maxWaitSeconds?, pollIntervalSeconds?)`
- `fetchTrace(traceId)`
- `fetchUnit(unitId)`
- `scoreUnit({ ref?, id? })`
- `skillReview(input)`
- `verifyToken(token)`

## RaterClient methods

- `nextUnit(pool, raterId)`
- `submitJudgment(unitId, choice, raterId)`

## Error types

- `PanelError`
- `PanelRateLimitError` (includes `scope` + `retryAfterSeconds`)
- `PanelScrubberError`
