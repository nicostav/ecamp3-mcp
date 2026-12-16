import { describe, expect, it } from 'vitest'
import { parseConfig, type Config } from '../../src/config.js'
import { EcampClient } from '../../src/client/http.js'
import {
  ApiError,
  AuthError,
  BlockedError,
  RequestLimitError,
  WriteBlockedError,
} from '../../src/client/errors.js'

const PASSWORD = 'correct-horse-battery'

function json(status: number, body: unknown, cookies: string[] = []): Response {
  const headers = new Headers({ 'content-type': 'application/problem+json' })
  for (const c of cookies) headers.append('set-cookie', c)
  return new Response(JSON.stringify(body), { status, headers })
}

function noContent(cookies: string[] = []): Response {
  const headers = new Headers()
  for (const c of cookies) headers.append('set-cookie', c)
  return new Response(null, { status: 204, headers })
}

interface Call {
  method: string
  path: string
  search: string
  cookie: string | undefined
  contentType: string | undefined
  userAgent: string | undefined
  redirect: RequestRedirect | undefined
}

/** Fake eCamp API: login, single-use refresh tokens, and one protected endpoint. */
class FakeEcamp {
  calls: Call[] = []
  private n = 0
  private validJwt = new Set<string>()
  private validRefresh = new Set<string>()
  refreshBroken = false
  loginBroken = false
  /** Cookie name prefix the fake server uses. */
  prefix = 'localhost_'

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    const cookie = headers.get('cookie') ?? undefined
    const method = init?.method ?? 'GET'
    this.calls.push({
      method,
      path: url.pathname.replace(/^\/api/, ''),
      search: url.search,
      cookie,
      contentType: headers.get('content-type') ?? undefined,
      userAgent: headers.get('user-agent') ?? undefined,
      redirect: init?.redirect,
    })
    const path = url.pathname.replace(/^\/api/, '')

    if (path === '/authentication_token' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { identifier: string; password: string }
      if (this.loginBroken || body.password !== PASSWORD) {
        return json(401, { code: 401, message: 'Invalid credentials.' })
      }
      return this.issue()
    }
    if (path === '/token/refresh' && method === 'POST') {
      const token = this.cookieValue(cookie, `${this.prefix}refresh_token`)
      if (this.refreshBroken || !token || !this.validRefresh.has(token)) {
        return json(401, { code: 401, message: 'Missing JWT Refresh Token' })
      }
      this.validRefresh.delete(token) // single use
      return this.issue()
    }
    if (path === '/redirect') {
      return new Response(null, { status: 302, headers: { location: 'http://evil.example/' } })
    }
    if (path === '/firewall') {
      return new Response('<html><title>Attention Required! | Cloudflare</title></html>', {
        status: 403,
        headers: { 'content-type': 'text/html; charset=UTF-8' },
      })
    }
    if (path === '/camps/missing') return json(404, { detail: 'Not Found', trace: ['secret'] })
    if (path === '/invalid') {
      return json(422, {
        detail: 'title: This value should not be blank.',
        violations: [{ propertyPath: 'title', message: 'This value should not be blank.' }],
      })
    }

    const jwt = this.cookieValue(cookie, `${this.prefix}jwt_hp`)
    if (!jwt || !this.validJwt.has(jwt)) return json(401, { code: 401, message: 'Expired' })
    return json(200, { ok: true })
  }

  /** Make all currently issued JWTs invalid (as if they expired). Refresh tokens stay valid. */
  expireJwts(): void {
    this.validJwt.clear()
  }

  count(path: string): number {
    return this.calls.filter((c) => c.path === path).length
  }

  private issue(): Response {
    const id = ++this.n
    this.validJwt.add(`hp${id}`)
    this.validRefresh.add(`r${id}`)
    const p = this.prefix
    return noContent([
      `${p}jwt_hp=hp${id}; path=/; samesite=strict`,
      `${p}jwt_s=s${id}; path=/; httponly; samesite=strict`,
      `${p}refresh_token=r${id}; path=/; httponly; samesite=strict`,
    ])
  }

  private cookieValue(header: string | undefined, name: string): string | undefined {
    return header
      ?.split('; ')
      .find((c) => c.startsWith(`${name}=`))
      ?.slice(name.length + 1)
  }
}

function config(overrides: Record<string, string | undefined> = {}): Config {
  return parseConfig({
    ECAMP_API_URL: 'http://localhost:3000/api',
    ECAMP_EMAIL: 'test@example.com',
    ECAMP_PASSWORD: PASSWORD,
    ECAMP_COOKIE_PREFIX: 'localhost_',
    ...overrides,
  })
}

function setup(overrides: Record<string, string | undefined> = {}, maxRequests?: number) {
  const server = new FakeEcamp()
  const client = new EcampClient(config(overrides), { fetch: server.fetch, maxRequests })
  return { server, client }
}

describe('authentication', () => {
  it('logs in lazily on the first request and sends the cookies', async () => {
    const { server, client } = setup()
    expect(server.calls).toHaveLength(0)

    await client.get('/camps')

    expect(server.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /authentication_token',
      'GET /camps',
    ])
    expect(server.calls[1]?.cookie).toContain('localhost_jwt_hp=hp1')
    expect(server.calls[1]?.cookie).toContain('localhost_jwt_s=s1')
  })

  it('reuses the session for later requests', async () => {
    const { server, client } = setup()
    await client.get('/camps')
    await client.get('/camps')
    expect(server.count('/authentication_token')).toBe(1)
  })

  it('refreshes once on 401 and retries, without logging in again', async () => {
    const { server, client } = setup()
    await client.get('/camps')
    server.expireJwts()

    const res = await client.get('/camps')

    expect(res.status).toBe(200)
    expect(server.count('/token/refresh')).toBe(1)
    expect(server.count('/authentication_token')).toBe(1)
  })

  it('handles rotating refresh tokens across several refreshes', async () => {
    const { server, client } = setup()
    await client.get('/camps')
    for (let i = 0; i < 3; i++) {
      server.expireJwts()
      await client.get('/camps')
    }
    expect(server.count('/token/refresh')).toBe(3)
    expect(server.count('/authentication_token')).toBe(1)
  })

  it('re-logs in when the refresh fails', async () => {
    const { server, client } = setup()
    await client.get('/camps')
    server.expireJwts()
    server.refreshBroken = true

    const res = await client.get('/camps')

    expect(res.status).toBe(200)
    expect(server.count('/token/refresh')).toBe(1)
    expect(server.count('/authentication_token')).toBe(2)
  })

  it('fails with AuthError when refresh and re-login both fail, without looping', async () => {
    const { server, client } = setup()
    await client.get('/camps')
    server.expireJwts()
    server.refreshBroken = true
    server.loginBroken = true

    await expect(client.get('/camps')).rejects.toBeInstanceOf(AuthError)
    expect(server.count('/token/refresh')).toBe(1)
    expect(server.count('/authentication_token')).toBe(2)
  })

  it('shares one renewal between concurrent requests that hit 401', async () => {
    const { server, client } = setup()
    await client.get('/camps')
    server.expireJwts()

    await Promise.all([client.get('/camps'), client.get('/camps'), client.get('/camps')])

    expect(server.count('/token/refresh')).toBe(1)
  })

  it('shares one login between concurrent first requests', async () => {
    const { server, client } = setup()
    await Promise.all([client.get('/camps'), client.get('/camps')])
    expect(server.count('/authentication_token')).toBe(1)
  })

  it('reports a wrong password without echoing it', async () => {
    const { client } = setup({ ECAMP_PASSWORD: 'wrong-password-123' })
    const error = await client.get('/camps').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AuthError)
    expect((error as Error).message).not.toContain('wrong-password-123')
  })

  it('points at ECAMP_COOKIE_PREFIX when login sets no matching cookies', async () => {
    const { client } = setup({ ECAMP_COOKIE_PREFIX: 'prod_' })
    const error = await client.get('/camps').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AuthError)
    expect((error as Error).message).toContain('ECAMP_COOKIE_PREFIX')
  })

  describe('with configured JWT cookies', () => {
    const cookies = { ECAMP_EMAIL: undefined, ECAMP_PASSWORD: undefined }

    it('sends them without logging in', async () => {
      const server = new FakeEcamp()
      server.expireJwts()
      const client = new EcampClient(
        config({ ...cookies, ECAMP_JWT_HP: 'hpX', ECAMP_JWT_S: 'sX' }),
        {
          fetch: server.fetch,
        },
      )
      await client.get('/camps').catch(() => undefined)
      expect(server.count('/authentication_token')).toBe(0)
      expect(server.calls[0]?.cookie).toContain('localhost_jwt_hp=hpX')
    })

    it('fails with AuthError when they are rejected', async () => {
      const { client } = setup({ ...cookies, ECAMP_JWT_HP: 'hpX', ECAMP_JWT_S: 'sX' })
      await expect(client.get('/camps')).rejects.toBeInstanceOf(AuthError)
    })
  })
})

describe('write guards', () => {
  it('allows reads in read-only mode but blocks every write method before any request', async () => {
    const { server, client } = setup({ ECAMP_READ_ONLY: 'true' })
    await client.get('/camps')
    const before = server.calls.length

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await expect(client.request(method, '/camps', { body: {} })).rejects.toBeInstanceOf(
        WriteBlockedError,
      )
    }
    expect(server.calls).toHaveLength(before)
  })

  it('always blocks DELETE', async () => {
    const { server, client } = setup()
    await expect(client.request('DELETE', '/camps/1', { camp: '1' })).rejects.toThrow(/Deleting/)
    expect(server.calls).toHaveLength(0)
  })

  it('allows DELETE only for activity responsibles, with the usual guards', async () => {
    const { server, client } = setup({ ECAMP_ALLOWED_CAMPS: 'abc' })
    await expect(
      client.request('DELETE', '/activity_responsibles/1', { camp: 'zzz' }),
    ).rejects.toBeInstanceOf(WriteBlockedError)
    await expect(client.request('DELETE', '/activities/1', { camp: 'abc' })).rejects.toThrow(
      /Deleting/,
    )
    expect(server.calls).toHaveLength(0)
    await client.request('DELETE', '/activity_responsibles/1', { camp: 'abc' })
    expect(server.calls.at(-1)).toMatchObject({ method: 'DELETE' })
    const readOnly = setup({ ECAMP_READ_ONLY: 'true' })
    await expect(
      readOnly.client.request('DELETE', '/activity_responsibles/1'),
    ).rejects.toBeInstanceOf(WriteBlockedError)
  })

  it('requires a camp that is in ECAMP_ALLOWED_CAMPS for writes', async () => {
    const { server, client } = setup({ ECAMP_ALLOWED_CAMPS: 'abc,def' })

    await expect(client.post('/activities', { body: {} })).rejects.toBeInstanceOf(WriteBlockedError)
    await expect(client.post('/activities', { body: {}, camp: 'zzz' })).rejects.toBeInstanceOf(
      WriteBlockedError,
    )
    expect(server.calls).toHaveLength(0)

    await expect(client.post('/activities', { body: {}, camp: 'abc' })).resolves.toMatchObject({
      status: 200,
    })
  })

  it('does not restrict reads to allowed camps', async () => {
    const { client } = setup({ ECAMP_ALLOWED_CAMPS: 'abc' })
    await expect(client.get('/camps')).resolves.toMatchObject({ status: 200 })
  })
})

describe('request cap', () => {
  it('aborts once the per-operation limit is reached', async () => {
    const { client } = setup({}, 3)
    client.startOperation(4) // login + 3 GETs
    await client.get('/camps')
    await client.get('/camps')
    await client.get('/camps')
    await expect(client.get('/camps')).rejects.toBeInstanceOf(RequestLimitError)
  })

  it('counts login and refresh requests', async () => {
    const { client } = setup()
    client.startOperation(1)
    await expect(client.get('/camps')).rejects.toBeInstanceOf(RequestLimitError)
  })

  it('resets on startOperation', async () => {
    const { client } = setup()
    client.startOperation(2)
    await client.get('/camps')
    await expect(client.get('/camps')).rejects.toBeInstanceOf(RequestLimitError)
    client.startOperation(5)
    await expect(client.get('/camps')).resolves.toMatchObject({ status: 200 })
  })

  it('defaults to 200 requests', async () => {
    const { client } = setup({}, 2)
    await client.get('/camps') // login + GET = 2
    await expect(client.get('/camps')).rejects.toBeInstanceOf(RequestLimitError)
  })
})

describe('request building', () => {
  it.each(['https://evil.example/x', '//evil.example/x', 'camps', '/a\\b'])(
    'rejects path %s',
    async (path) => {
      const { client } = setup()
      await expect(client.get(path)).rejects.toThrow(/Invalid API path/)
    },
  )

  it('encodes query parameters, arrays as key[]', async () => {
    const { server, client } = setup()
    await client.get('/activities', {
      query: { camp: 'abc', 'period[]': undefined, category: ['x', 'y'], flag: true },
    })
    const search = decodeURIComponent(server.calls.at(-1)?.search ?? '')
    expect(search).toBe('?camp=abc&category[]=x&category[]=y&flag=true')
  })

  it('sends JSON for POST and merge-patch for PATCH', async () => {
    const { server, client } = setup()
    await client.post('/camps', { body: { title: 't' }, camp: undefined })
    await client.patch('/camps/1', { body: { title: 't' } })
    expect(server.calls.at(-2)?.contentType).toBe('application/json')
    expect(server.calls.at(-1)?.contentType).toBe('application/merge-patch+json')
  })

  it('identifies itself with a User-Agent of its own', async () => {
    const { server, client } = setup()
    await client.get('/camps')
    expect(
      server.calls.every((c) => /^ecamp3-mcp\/\S+ \(\+https:\/\//.test(c.userAgent ?? '')),
    ).toBe(true)
  })

  it('does not follow redirects', async () => {
    const { server, client } = setup()
    await expect(client.get('/redirect')).rejects.toThrow(/redirect/i)
    expect(server.calls.at(-1)?.redirect).toBe('manual')
  })
})

describe('errors', () => {
  it('tells a firewall page from an eCamp refusal', async () => {
    const { client } = setup()
    const error = await client.get('/firewall').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BlockedError)
    expect((error as BlockedError).status).toBe(403)
  })

  it('translates 422 into field-level messages', async () => {
    const { client } = setup()
    const error = await client
      .post('/invalid', { body: {}, camp: undefined })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(422)
    expect((error as ApiError).message).toContain('title: This value should not be blank.')
    expect((error as ApiError).violations).toEqual([
      { field: 'title', message: 'This value should not be blank.' },
    ])
  })

  it('translates 404 without leaking server traces', async () => {
    const { client } = setup()
    const error = await client.get('/camps/missing').catch((e: unknown) => e)
    expect((error as ApiError).status).toBe(404)
    expect((error as Error).message).not.toContain('secret')
  })

  it('reports an unreachable server without secrets', async () => {
    const failing: typeof fetch = () => Promise.reject(new TypeError('connect ECONNREFUSED'))
    const client = new EcampClient(config(), { fetch: failing })
    const error = await client.get('/camps').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as Error).message).toContain('localhost:3000')
    expect((error as Error).message).not.toContain(PASSWORD)
  })
})
