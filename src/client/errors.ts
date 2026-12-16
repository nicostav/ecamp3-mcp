/** Base class. Messages are safe to show to the model: no cookies, passwords or request bodies. */
export class EcampError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = new.target.name
  }
}

export class AuthError extends EcampError {}

/** A write was refused by the client guards (read-only mode, camp allow-list, no deletes). */
export class WriteBlockedError extends EcampError {}

export class RequestLimitError extends EcampError {}

/** A name given by the model matched no resource, or more than one. The message says how to fix it. */
export class LookupError extends EcampError {}

export interface Violation {
  field: string
  message: string
}

export class ApiError extends EcampError {
  constructor(
    message: string,
    readonly status: number,
    readonly violations: Violation[] = [],
  ) {
    super(message)
  }
}

/** The request never reached eCamp: a firewall or proxy in front of it answered with a web page. */
export class BlockedError extends ApiError {}

const MAX_DETAIL = 300

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

function truncate(text: string): string {
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text
}

function extractViolations(body: Record<string, unknown>): Violation[] {
  if (!Array.isArray(body.violations)) return []
  return body.violations.flatMap((v: unknown) => {
    const r = asRecord(v)
    return typeof r.message === 'string'
      ? [{ field: typeof r.propertyPath === 'string' ? r.propertyPath : '', message: r.message }]
      : []
  })
}

/**
 * Turn an eCamp error response into a readable error.
 * Only `violations`, `detail` and `message` are used. Development instances also return stack
 * traces, which must never reach the model.
 */
export function toApiError(status: number, body: unknown, method: string, path: string): ApiError {
  const b = asRecord(body)
  const detail =
    typeof b.detail === 'string' ? b.detail : typeof b.message === 'string' ? b.message : undefined
  const where = `${method} ${path}`

  if (status === 422) {
    const violations = extractViolations(b)
    const list =
      violations.length > 0
        ? violations.map((v) => (v.field ? `${v.field}: ${v.message}` : v.message)).join('; ')
        : truncate(detail ?? 'no details')
    return new ApiError(`Validation failed (422) for ${where}: ${list}`, status, violations)
  }
  if (status === 403) {
    return new ApiError(
      `Forbidden (403) for ${where}: your user lacks permission. Writing needs at least the ` +
        `member role in the camp.`,
      status,
    )
  }
  if (status === 404) {
    return new ApiError(`Not found (404): ${where}`, status)
  }
  if (status >= 500) {
    return new ApiError(`eCamp server error (${status}) for ${where}`, status)
  }
  return new ApiError(
    `Request failed (${status}) for ${where}${detail ? `: ${truncate(detail)}` : ''}`,
    status,
  )
}
