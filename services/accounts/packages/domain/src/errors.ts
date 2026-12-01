// Domain errors carry a stable code and the HTTP status the app maps them to.
// Messages never include a value from the request (no emails, subjects, file contents).

export const ERROR_STATUS = {
  invalid_request: 400,
  parent_mismatch: 400,
  manifest_account_mismatch: 400,
  unauthorized: 401,
  device_revoked: 401,
  session_revoked: 401,
  session_outdated: 401,
  invalid_token: 401,
  forbidden: 403,
  csrf: 403,
  device_session_required: 403,
  not_found: 404,
  unknown_service: 404,
  link_conflict: 409,
  provider_already_linked: 409,
  last_link: 409,
  key_slots_full: 409,
  precondition_failed: 412,
  payload_too_large: 413,
  snapshot_rejected: 422,
  precondition_required: 428,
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
