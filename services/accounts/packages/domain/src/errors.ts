// Domain errors carry a stable code and the HTTP status the app maps them to.
// Messages never include a value from the request (no emails, subjects).

export const ERROR_STATUS = {
  invalid_request: 400,
  unauthorized: 401,
  device_revoked: 401,
  session_revoked: 401,
  forbidden: 403,
  csrf: 403,
  device_session_required: 403,
  browser_session_required: 403,
  session_not_fresh: 403,
  not_found: 404,
  agency_unknown: 404,
  link_conflict: 409,
  provider_already_linked: 409,
  last_link: 409,
  account_not_empty: 409,
  precondition_failed: 412,
  payload_too_large: 413,
  plugin_rejected: 422,
  invalid_agency: 422,
  invalid_skill: 422,
  invalid_key: 422,
  key_unknown: 422,
  precondition_required: 428,
  too_many_requests: 429,
} as const;
export type ErrorCode = keyof typeof ERROR_STATUS;

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly detail: Record<string, string | number | null>;
  constructor(code: ErrorCode, detail: Record<string, string | number | null> = {}) {
    super(code);
    this.name = 'DomainError';
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.detail = detail;
  }
  toJSON(): Record<string, unknown> {
    return { error: this.code, ...this.detail };
  }
}

export const isDomainError = (e: unknown): e is DomainError => e instanceof DomainError;
