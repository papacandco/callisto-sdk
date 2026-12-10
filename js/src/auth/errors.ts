/**
 * An error answer of callisto-auth: `{"error": "<code>", ...extra}` with an
 * HTTP status. `code` is the stable part (`invalid_grant`, `weak_password`,
 * `otp_refused`, `step_up_required`, `provider_unavailable`, ...).
 */
export class AuthApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: Record<string, unknown>;
  /** Seconds to wait before retrying, from `Retry-After`, when the server sent one. */
  readonly retryAfter?: number;

  constructor(status: number, code: string, body: Record<string, unknown>, retryAfter?: number) {
    super(`Callisto Auth: ${code} (HTTP ${status})`);
    this.name = "AuthApiError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryAfter = retryAfter;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** The network or the browser failed before an answer (offline, CORS, aborted, no WebAuthn). */
export class AuthClientError extends Error {
  readonly code: string;

  constructor(code: string, message: string, cause?: unknown) {
    super(message);
    this.name = "AuthClientError";
    this.code = code;
    this.cause = cause;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** A bearer token that does not verify: bad signature, expired, wrong issuer or audience. */
export class AuthTokenError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`Callisto Auth token refused: ${reason}`);
    this.name = "AuthTokenError";
    this.reason = reason;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
