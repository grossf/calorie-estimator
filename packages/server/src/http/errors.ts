/**
 * One error shape for the whole API:
 *
 * ```json
 * { "error": { "code": "unauthorized", "message": "…", "details": [ … ] } }
 * ```
 *
 * `code` is the stable, machine-readable half — the frontend branches on it.
 * `message` is for a human reading a log or a toast and is never load-bearing.
 * `details` appears only for validation failures, where "which field" is the
 * whole point.
 *
 * Unexpected throws become a generic 500 with the real message logged, not
 * serialised: the LAN is trusted enough to skip TLS (spec §0.1), not so trusted
 * that a SQLite path belongs in a response body.
 */

export type ErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'invalid_credentials'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'upstream_error'
  | 'internal_error';

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
}

/** Anything thrown as an `ApiError` is a deliberate response, not a bug. */
export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(statusCode: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) this.details = details;
  }

  static badRequest(message: string, details?: unknown): ApiError {
    return new ApiError(400, 'bad_request', message, details);
  }

  static unauthorized(message = 'Authentication required.'): ApiError {
    return new ApiError(401, 'unauthorized', message);
  }

  /**
   * Login specifically. Distinct from `unauthorized` (no valid session) so the
   * frontend can tell "your password is wrong" from "you were logged out".
   */
  static invalidCredentials(): ApiError {
    return new ApiError(401, 'invalid_credentials', 'Username or password is wrong.');
  }

  static forbidden(message = 'Not allowed.'): ApiError {
    return new ApiError(403, 'forbidden', message);
  }

  static notFound(message = 'Not found.'): ApiError {
    return new ApiError(404, 'not_found', message);
  }

  static conflict(message: string, details?: unknown): ApiError {
    return new ApiError(409, 'conflict', message, details);
  }

  /**
   * The Claude call did not produce a usable answer. Distinct from
   * `internal_error` because it is neither a bug here nor the client's mistake:
   * the text the user typed is still good and the sensible response is "try
   * again", which the frontend can only offer if it can tell the two apart.
   */
  static upstream(message: string): ApiError {
    return new ApiError(502, 'upstream_error', message);
  }

  toEnvelope(): ErrorEnvelope {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details === undefined ? {} : { details: this.details }),
      },
    };
  }
}
