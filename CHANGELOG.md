## v0.2.0 — server sync

- Refactored SDK into modules: `client`, `rater`, `signing`, `scrubber`, `retry`, `errors`, `types`.
- Added `RaterClient` with `nextUnit(pool, raterId)` and `submitJudgment(unitId, choice, raterId)`.
- Added `TraceResult` discriminated union for async trace ingest (`done` | `pending`).
- Added `ingestTraceAndWait(...)` poll helper.
- Added dual-secret support via `siteSecretSource: 'raw'` (`x-panel-ingest-secret`).
- Added scrubber modes: `off`, `self-sign`, `proxy`.
- Added typed errors: `PanelError`, `PanelRateLimitError`, `PanelScrubberError`.
- Added retries for 429 + 5xx with backoff and `AbortSignal.timeout(...)` per request.
- Added/updated tests for signatures, scrubber JWT shape, async trace polling, and 429 retries.
- Updated package version to `0.2.0` and Node engine to `>=20`.
