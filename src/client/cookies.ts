interface Cookie {
  value: string
  secure: boolean
  /** Epoch milliseconds; undefined for session cookies. */
  expiresAt: number | undefined
}

/** `localhost` and loopback addresses, the only hosts where `Secure` cookies are sent over http. */
export function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]'
  )
}

/**
 * In-memory cookie jar for a single API origin.
 *
 * Domain, path and SameSite attributes are ignored on purpose: the client only ever talks to
 * one origin and never follows redirects. Values are secrets (JWTs), so the jar never exposes
 * them through `toJSON` or `util.inspect`; only cookie names are visible.
 */
export class CookieJar {
  private readonly cookies = new Map<string, Cookie>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Store a cookie directly, e.g. from configuration. */
  set(name: string, value: string): void {
    this.cookies.set(name, { value, secure: false, expiresAt: undefined })
  }

  get(name: string): string | undefined {
    this.evictExpired()
    return this.cookies.get(name)?.value
  }

  has(name: string): boolean {
    return this.get(name) !== undefined
  }

  delete(name: string): void {
    this.cookies.delete(name)
  }

  names(): string[] {
    this.evictExpired()
    return [...this.cookies.keys()]
  }

  /** Apply the values of `Set-Cookie` response headers. */
  storeFromHeaders(setCookieHeaders: readonly string[]): void {
    for (const header of setCookieHeaders) {
      this.storeOne(header)
    }
  }

  /**
   * Value of the `Cookie` request header for `url`, or undefined when no cookie applies.
   * `Secure` cookies are withheld from plain http except for loopback hosts, where eCamp
   * runs over http during development.
   */
  headerFor(url: URL): string | undefined {
    this.evictExpired()
    const sendSecure = url.protocol === 'https:' || isLoopbackHost(url.hostname)
    const parts: string[] = []
    for (const [name, cookie] of this.cookies) {
      if (cookie.secure && !sendSecure) continue
      parts.push(`${name}=${cookie.value}`)
    }
    return parts.length > 0 ? parts.join('; ') : undefined
  }

  toJSON(): { cookies: string[] } {
    return { cookies: this.names() }
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `CookieJar { ${this.names().join(', ')} }`
  }

  private storeOne(header: string): void {
    const [pair = '', ...attributes] = header.split(';')
    const eq = pair.indexOf('=')
    if (eq <= 0) return
    const name = pair.slice(0, eq).trim()
    const value = pair.slice(eq + 1).trim()

    let secure = false
    let maxAge: number | undefined
    let expires: number | undefined
    for (const attribute of attributes) {
      const sep = attribute.indexOf('=')
      const key = (sep === -1 ? attribute : attribute.slice(0, sep)).trim().toLowerCase()
      const val = sep === -1 ? '' : attribute.slice(sep + 1).trim()
      if (key === 'secure') secure = true
      else if (key === 'max-age' && /^-?\d+$/.test(val)) maxAge = Number(val)
      else if (key === 'expires') {
        const t = Date.parse(val)
        if (!Number.isNaN(t)) expires = t
      }
    }

    // Max-Age wins over Expires (RFC 6265 §5.3).
    let expiresAt: number | undefined
    if (maxAge !== undefined) expiresAt = this.now() + maxAge * 1000
    else if (expires !== undefined) expiresAt = expires

    if (expiresAt !== undefined && expiresAt <= this.now()) {
      this.cookies.delete(name)
      return
    }
    this.cookies.set(name, { value, secure, expiresAt })
  }

  private evictExpired(): void {
    const now = this.now()
    for (const [name, cookie] of this.cookies) {
      if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) this.cookies.delete(name)
    }
  }
}
