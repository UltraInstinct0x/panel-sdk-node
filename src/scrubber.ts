import { PanelScrubberError } from './errors';
import { createScrubberAttestation } from './signing';
import type { PanelOptions } from './types';

export async function buildScrubberHeaders(args: {
  opts: PanelOptions;
  body: string;
  requestTimeoutMs: number;
  f: typeof fetch;
}): Promise<{ attestation?: string; forwardedBody: string }> {
  const scrubberMode = args.opts.scrubberMode ?? 'off';
  const engineVersion = args.opts.engineVersion ?? '0.2.0';

  if (scrubberMode === 'off') {
    return { forwardedBody: args.body };
  }

  if (scrubberMode === 'self-sign') {
    if (!args.opts.scrubberSecret) {
      throw new PanelScrubberError('scrubberSecret is required when scrubberMode=self-sign', 500, {});
    }
    const attestation = createScrubberAttestation({
      secret: args.opts.scrubberSecret,
      rawBody: args.body,
      engineVersion,
      mode: 'text',
    });
    return { attestation, forwardedBody: args.body };
  }

  if (!args.opts.scrubberUrl) {
    throw new PanelScrubberError('scrubberUrl is required when scrubberMode=proxy', 500, {});
  }

  const scrubberRes = await args.f(new URL('/scrub', args.opts.scrubberUrl).toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: args.body,
    signal: AbortSignal.timeout(args.requestTimeoutMs),
  });

  const scrubbedText = await scrubberRes.text();
  if (!scrubberRes.ok) {
    throw new PanelScrubberError('scrubber proxy request failed', scrubberRes.status, { raw: scrubbedText });
  }

  const attestation = scrubberRes.headers.get('x-scrubber-attestation') ?? undefined;
  if (!attestation) {
    throw new PanelScrubberError('scrubber proxy missing x-scrubber-attestation', 502, {});
  }

  return {
    attestation,
    forwardedBody: scrubbedText || args.body,
  };
}
