import type { Config } from '../config.js'
import { CookieJar } from './cookies.js'
import { readUserIri } from './jwt.js'
import {
  ApiError,
  AuthError,
  BlockedError,
  RequestLimitError,
  WriteBlockedError,
  toApiError,
} from './errors.js'
import { USER_AGENT } from '../version.js'

export type QueryValue = string | number | boolean | readonly (string | number | boolean)[]

export interface RequestOptions {
  /** Query parameters. Arrays are sent as `key[]=a&key[]=b`, as eCamp's filters expect. */
  query?: Record<string, QueryValue | undefined>
  /** JSON body. */
  body?: unknown
  /**
   * ID of the camp a write affects. Required for writes when `ECAMP_ALLOWED_CAMPS` is set,
   * and checked against it.
   */
  camp?: string
}

export interface ApiResponse<T = unknown> {
  status: number
  /** Parsed JSON, or undefined for empty responses (e.g. 204). */
  body: T
}

export interface ClientOptions {
  /** Injectable for tests. */
  fetch?: typeof fetch
  /** Maximum HTTP requests per operation (see `startOperation`). Default 200. */
  maxRequests?: number
  timeoutMs?: number
}

const DEFAULT_MAX_REQUESTS = 200
const DEFAULT_TIMEOUT_MS = 30_000
/** The only resources that may be deleted: removing a responsible person from an activity. */
const DELETABLE = /^\/activity_responsibles\/[^/?#]+$/

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

interface RawResponse {
  status: number
  body: unknown
}

/**
 * Minimal eCamp REST client: cookie-based JWT auth, lazy login, single refresh then re-login
 * on 401, write guards and a per-operation request cap.
 */
export class EcampClient {
  private readonly jar = new CookieJar()
  private readonly doFetch: typeof fetch
  private readonly defaultLimit: number
  private readonly timeoutMs: number
  private readonly base: URL
  private budget: { limit: number; used: number }
  /** Increments whenever the session is renewed, so concurrent 401s trigger one renewal. */
  private generation = 0
  private renewal: Promise<void> | undefined

  constructor(
    private readonly config: Config,
    options: ClientOptions = {},
  ) {
    this.doFetch = options.fetch ?? fetch
    this.defaultLimit = options.maxRequests ?? DEFAULT_MAX_REQUESTS
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.budget = { limit: this.defaultLimit, used: 0 }
    this.base = new URL(config.apiUrl)
    if (config.auth.type === 'cookies') {
      this.jar.set(this.cookieName('jwt_hp'), config.auth.jwtHp)
      this.jar.set(this.cookieName('jwt_s'), config.auth.jwtS)
    }
  }

  /** Reset the request counter. Call once at the start of each tool call. */
  startOperation(limit: number = this.defaultLimit): void {
    this.budget = { limit, used: 0 }
  }

  /**
   * IRI of the logged-in user, read from the session cookie. Needed for filters such as
   * `GET /camps?campCollaborator=<iri>`.
   */
  async currentUserIri(): Promise<string> {
    await this.ensureSession()
    return readUserIri(this.jar.get(this.cookieName('jwt_hp')) ?? '')
  }

  get<T = unknown>(path: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    return this.request<T>('GET', path, options)
  }

  delete<T = unknown>(path: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    return this.request<T>('DELETE', path, options)
  }

  post<T = unknown>(path: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    return this.request<T>('POST', path, options)
  }

  patch<T = unknown>(path: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    return this.request<T>('PATCH', path, options)
  }

  async request<T = unknown>(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<ApiResponse<T>> {
    method = method.toUpperCase()
    this.guardWrite(method, path, options.camp)
    await this.ensureSession()

    const generation = this.generation
    let res = await this.send(method, path, options)
    if (res.status === 401) {
      await this.renewSession(generation)
      res = await this.send(method, path, options)
      if (res.status === 401) {
        throw new AuthError('eCamp rejected the credentials after refresh and re-login.')
      }
    }
    if (res.status >= 400) throw toApiError(res.status, res.body, method, path)
    return { status: res.status, body: res.body as T }
  }

  // --- guards -------------------------------------------------------------------------------

  private guardWrite(method: string, path: string, camp: string | undefined): void {
    if (!WRITE_METHODS.has(method)) return
    if (method === 'DELETE' && !DELETABLE.test(path.split('?')[0] ?? '')) {
      throw new WriteBlockedError('Deleting is not supported by this server.')
    }
    if (this.config.readOnly) {
      throw new WriteBlockedError('Write blocked: server runs in read-only mode (ECAMP_READ_ONLY).')
    }
    const allowed = this.config.allowedCamps
    if (allowed.length > 0) {
      if (camp === undefined) {
        throw new WriteBlockedError(
          'Write blocked: ECAMP_ALLOWED_CAMPS is set and this write does not name a camp.',
        )
      }
      if (!allowed.includes(camp)) {
        throw new WriteBlockedError(`Write blocked: camp ${camp} is not in ECAMP_ALLOWED_CAMPS.`)
      }
    }
  }

  // --- session ------------------------------------------------------------------------------

  private cookieName(name: string): string {
    return `${this.config.cookiePrefix}${name}`
  }

  private hasSession(): boolean {
    return this.jar.has(this.cookieName('jwt_hp')) && this.jar.has(this.cookieName('jwt_s'))
  }

  private async ensureSession(): Promise<void> {
    if (this.hasSession()) return
    if (this.config.auth.type !== 'password') {
      throw new AuthError('No JWT cookies configured. Set ECAMP_JWT_HP and ECAMP_JWT_S.')
    }
    await this.exclusive(() => (this.hasSession() ? Promise.resolve() : this.login()))
  }

  /** Refresh once, then re-login. Concurrent callers share one renewal. */
  private async renewSession(failedGeneration: number): Promise<void> {
    // Another request already renewed the session since this one was sent.
    if (this.generation !== failedGeneration) return
    await this.exclusive(async () => {
      if (this.generation !== failedGeneration) return
      try {
        await this.refresh()
      } catch (refreshError) {
        if (this.config.auth.type !== 'password') {
          throw new AuthError(
            'Session expired and cannot be renewed with JWT cookies. Copy fresh cookies or use ' +
              'ECAMP_EMAIL and ECAMP_PASSWORD.',
            { cause: refreshError },
          )
        }
        await this.login()
      }
      this.generation++
    })
  }

  private async exclusive(fn: () => Promise<void>): Promise<void> {
    while (this.renewal) await this.renewal.catch(() => undefined)
    const run = fn()
    this.renewal = run
    try {
      await run
    } finally {
      if (this.renewal === run) this.renewal = undefined
    }
  }

  private async login(): Promise<void> {
    const auth = this.config.auth
    if (auth.type !== 'password') throw new AuthError('Login needs ECAMP_EMAIL and ECAMP_PASSWORD.')
    this.jar.delete(this.cookieName('jwt_hp'))
    this.jar.delete(this.cookieName('jwt_s'))
    const res = await this.send('POST', '/authentication_token', {
      body: { identifier: auth.email, password: auth.password },
    })
    if (res.status === 401) {
      throw new AuthError('Login failed: eCamp rejected the email or password.')
    }
    if (res.status >= 400) throw toApiError(res.status, res.body, 'POST', '/authentication_token')
    this.assertSessionCookies('Login')
    this.generation++
  }

  private async refresh(): Promise<void> {
    const res = await this.send('POST', '/token/refresh', {})
    if (res.status >= 400) throw toApiError(res.status, res.body, 'POST', '/token/refresh')
    this.assertSessionCookies('Token refresh')
  }

  private assertSessionCookies(what: string): void {
    if (!this.hasSession()) {
      throw new AuthError(
        `${what} succeeded but no ${this.cookieName('jwt_hp')} / ${this.cookieName('jwt_s')} ` +
          `cookies were received. Check ECAMP_COOKIE_PREFIX.`,
      )
    }
  }

  // --- transport ----------------------------------------------------------------------------

  private buildUrl(path: string, query: RequestOptions['query']): URL {
    // Only API-relative paths: never let a caller steer requests (and cookies) to another host.
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
      throw new Error(`Invalid API path: ${path}`)
    }
    const url = new URL(this.base.href.replace(/\/+$/, '') + path)
    if (url.origin !== this.base.origin) throw new Error(`Invalid API path: ${path}`)
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined) continue
      if (Array.isArray(value)) {
        for (const v of value) url.searchParams.append(`${key}[]`, String(v))
      } else {
        url.searchParams.append(key, String(value))
      }
    }
    return url
  }

  private async send(method: string, path: string, options: RequestOptions): Promise<RawResponse> {
    if (this.budget.used >= this.budget.limit) {
      throw new RequestLimitError(
        `Request limit of ${this.budget.limit} per operation reached; aborting. ` +
          `Narrow the query (filters, a single camp or period).`,
      )
    }
    this.budget.used++

    const url = this.buildUrl(path, options.query)
    const headers: Record<string, string> = {
      Accept: 'application/hal+json',
      'User-Agent': USER_AGENT,
    }
    const cookie = this.jar.headerFor(url)
    if (cookie) headers.Cookie = cookie
    let body: string | undefined
    if (options.body !== undefined) {
      body = JSON.stringify(options.body)
      // VERIFY: API Platform expects merge-patch for PATCH; confirm against the instance.
      headers['Content-Type'] =
        method === 'PATCH' ? 'application/merge-patch+json' : 'application/json'
    }

    let response: Response
    try {
      response = await this.doFetch(url, {
        method,
        headers,
        body,
        // Never follow redirects: they could carry cookies to another origin.
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      const reason = error instanceof Error ? error.name : 'error'
      throw new ApiError(`Could not reach eCamp at ${this.base.origin} (${reason}).`, 0)
    }

    this.jar.storeFromHeaders(response.headers.getSetCookie())

    if (response.status >= 300 && response.status < 400) {
      throw new ApiError(
        `Unexpected redirect (${response.status}) for ${method} ${path}.`,
        response.status,
      )
    }
    // eCamp answers errors with JSON. A web page instead comes from a firewall or proxy in front.
    if (response.status === 403 && (response.headers.get('content-type') ?? '').includes('html')) {
      throw new BlockedError(
        `Blocked (403) before reaching eCamp for ${method} ${path}: a firewall answered with a web page.`,
        403,
      )
    }
    return { status: response.status, body: await this.parseBody(response) }
  }

  private async parseBody(response: Response): Promise<unknown> {
    const text = await response.text()
    if (text === '') return undefined
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }
}
