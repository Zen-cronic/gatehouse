// The error body is always {"error": {"code", "message"}} and the codes are
// exactly the spec's. Throw an AppError from anywhere in a request; the
// error handler in app.ts turns it into the response.

export type ErrorCode =
  // 400
  | 'validation_error'
  | 'invalid_local_time'
  | 'invalid_card'
  | 'max_per_order_exceeded'
  | 'invalid_promo_code'
  | 'team_too_deep'
  | 'team_cycle'
  | 'unsupported_media_type'
  // 401
  | 'unauthenticated'
  // 402
  | 'payment_declined'
  // 403
  | 'forbidden'
  // 404
  | 'not_found'
  // 409
  | 'email_taken'
  | 'slug_taken'
  | 'already_member'
  | 'team_not_empty'
  | 'last_owner'
  | 'no_ticket_types'
  | 'event_cancelled'
  | 'quantity_below_sold'
  | 'sold_out'
  | 'seat_unavailable'
  | 'sales_closed'
  | 'idempotency_conflict'
  | 'promo_code_taken'
  | 'promo_code_exhausted'
  | 'promo_code_already_used'
  | 'max_redemptions_below_used'
  | 'invalid_order_state'
  | 'already_refunded'
  | 'ticket_checked_in'
  | 'not_sold_out'
  | 'already_on_waitlist'
  | 'already_checked_in'
  | 'ticket_void'
  | 'transfer_closed'
  | 'transfer_limit_reached'
  // 413
  | 'payload_too_large'
  // 429
  | 'rate_limited'
  // 500, never thrown on purpose
  | 'service_unavailable'
  | 'internal_error';

export type BadRequestCode =
  | 'validation_error'
  | 'invalid_local_time'
  | 'invalid_card'
  | 'max_per_order_exceeded'
  | 'invalid_promo_code'
  | 'team_too_deep'
  | 'team_cycle'
  | 'unsupported_media_type';

export type ConflictCode =
  | 'email_taken'
  | 'slug_taken'
  | 'already_member'
  | 'team_not_empty'
  | 'last_owner'
  | 'no_ticket_types'
  | 'event_cancelled'
  | 'quantity_below_sold'
  | 'sold_out'
  | 'seat_unavailable'
  | 'sales_closed'
  | 'idempotency_conflict'
  | 'promo_code_taken'
  | 'promo_code_exhausted'
  | 'promo_code_already_used'
  | 'max_redemptions_below_used'
  | 'invalid_order_state'
  | 'already_refunded'
  | 'ticket_checked_in'
  | 'not_sold_out'
  | 'already_on_waitlist'
  | 'already_checked_in'
  | 'ticket_void'
  | 'transfer_closed'
  | 'transfer_limit_reached';

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export interface ErrorBody {
  error: { code: ErrorCode; message: string };
}

export function errorBody(code: ErrorCode, message: string): ErrorBody {
  return { error: { code, message } };
}

/**
 * 503 `service_unavailable`: the request could not be completed for now and
 * may be repeated as it is. Used when an order is committed but the
 * database could not confirm it is on disk (E11); the repeat, with the same
 * `Idempotency-Key`, returns the stored answer.
 */
export function serviceUnavailable(message = 'The service is busy, try again shortly'): AppError {
  return new AppError(503, 'service_unavailable', message, { 'retry-after': '1' });
}

/** 400 `validation_error`. The message must never quote the rejected value. */
export function validationError(message = 'The request is not valid'): AppError {
  return new AppError(400, 'validation_error', message);
}

/** 400 with one of the specific codes. */
export function badRequest(code: BadRequestCode, message: string): AppError {
  return new AppError(400, code, message);
}

/** 401 `unauthenticated`. */
export function unauthenticated(message = 'A valid bearer token is required'): AppError {
  return new AppError(401, 'unauthenticated', message);
}

/** 402 `payment_declined`. */
export function paymentDeclined(message = 'The card was declined'): AppError {
  return new AppError(402, 'payment_declined', message);
}

/** 403 `forbidden`: a member of the org who may not do this. */
export function forbidden(message = 'You are not allowed to do this'): AppError {
  return new AppError(403, 'forbidden', message);
}

/** 404 `not_found`: the resource does not exist, or the caller may not see it. */
export function notFound(message = 'Not found'): AppError {
  return new AppError(404, 'not_found', message);
}

/** 409 with the spec's code for the state conflict. */
export function conflict(code: ConflictCode, message: string): AppError {
  return new AppError(409, code, message);
}

/** 413 `payload_too_large`. */
export function payloadTooLarge(message = 'The request body is too large'): AppError {
  return new AppError(413, 'payload_too_large', message);
}

/** 429 `rate_limited`, with a Retry-After header in whole seconds. */
export function rateLimited(retryAfterSeconds: number, message = 'Too many attempts, try again later'): AppError {
  return new AppError(429, 'rate_limited', message, {
    'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))),
  });
}
