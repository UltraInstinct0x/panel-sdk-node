export class PanelError extends Error {
  status: number;
  body: unknown;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'PanelError';
    this.status = status;
    this.body = body;
  }
}

export class PanelRateLimitError extends PanelError {
  scope?: string;
  retryAfterSeconds: number;

  constructor(status: number, body: unknown, retryAfterSeconds: number, scope?: string) {
    super('Panel rate limited', status, body);
    this.name = 'PanelRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
    this.scope = scope;
  }
}

export class PanelScrubberError extends PanelError {
  constructor(message: string, status: number, body: unknown) {
    super(message, status, body);
    this.name = 'PanelScrubberError';
  }
}
