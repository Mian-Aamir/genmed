/** An error whose message is safe to show to the client. */
export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status  = status;
    this.details = details;
  }
}

export function notFoundHandler(_req, _res, next) {
  next(new HttpError(404, 'Not found.'));
}

// SECURITY (Activity 6 Task 5): Never send stack traces, SQL text, file paths or
// library error details to the client.  Unexpected errors log on the server only;
// the client always receives one generic message.
// eslint-disable-next-line no-unused-vars
export function errorHandler(error, _req, res, _next) {
  if (error instanceof HttpError) {
    const body = { ok: false, message: error.message };
    if (error.details)    body.errors     = error.details;
    // Safe, route-chosen extra fields (e.g. a pharma company's approval status at login).
    if (error.extra)      Object.assign(body, error.extra);
    if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
    return res.status(error.status).json(body);
  }

  // Malformed JSON or oversized body from express.json().
  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, message: 'Invalid request body.' });
  }
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, message: 'Request body is too large.' });
  }

  // PostgreSQL constraint violations: map to safe HTTP responses.
  // 23505 = unique_violation  (e.g. duplicate-email race condition)
  if (error?.code === '23505') {
    return res.status(409).json({ ok: false, message: 'That record already exists.' });
  }
  // 23503 = foreign_key_violation, 23514 = check_violation
  if (error?.code === '23503' || error?.code === '23514') {
    console.error('[genmed-api] DB constraint violation:', error.detail || error.message);
    return res.status(400).json({ ok: false, message: 'Invalid request data.' });
  }

  console.error('[genmed-api] Unexpected error:', error);
  return res.status(500).json({ ok: false, message: 'Something went wrong. Please try again later.' });
}
