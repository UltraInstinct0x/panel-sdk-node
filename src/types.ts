export type SiteSecretSource = 'env' | 'raw';
export type ScrubberMode = 'off' | 'self-sign' | 'proxy';

export interface PanelOptions {
  baseUrl: string;
  siteKey: string;
  siteSecret: string;
  siteSecretSource?: SiteSecretSource;
  scrubberMode?: ScrubberMode;
  scrubberSecret?: string;
  scrubberUrl?: string;
  engineVersion?: string;
  timeoutSeconds?: number;
  maxRetries?: number;
  fetch?: typeof fetch;
}

export interface IngestTraceInput {
  traceId?: string;
  sourceAgent: string;
  blob: Record<string, unknown>;
}

export type TraceResultDone = {
  status: 'done';
  traceId: string;
  unitIds: string[];
  structuralCount: number;
  llmCount: number;
  skippedCount: number;
};

export type TraceResultPending = {
  status: 'pending';
  traceId: string;
  pollUrl: string;
};

export type TraceResult = TraceResultDone | TraceResultPending;

export interface VerifyResult {
  ok: boolean;
  trust?: number;
  tier_used?: 'C0' | 'C1' | 'C2' | 'C3';
  unit_ids?: string[];
  reason?: string;
  payload?: Record<string, unknown>;
  error?: string;
}

export interface RetryConfig {
  maxRetries: number;
}
