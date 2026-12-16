import { describe, expect, it } from 'vitest'
import { parseConfig } from '../../src/config.js'
import { EcampClient } from '../../src/client/http.js'
import { AuthError } from '../../src/client/errors.js'

// Runs against a local eCamp instance (see AGENTS.md §8). Never point this at production.
const env = {
  ECAMP_API_URL: process.env.ECAMP_API_URL ?? 'http://localhost:3000/api',
  ECAMP_EMAIL: process.env.ECAMP_EMAIL ?? 'test@example.com',
  ECAMP_PASSWORD: process.env.ECAMP_PASSWORD ?? 'test',
  ECAMP_COOKIE_PREFIX: process.env.ECAMP_COOKIE_PREFIX ?? 'localhost_',
}

/** Records requests and can strip the JWT cookies once to provoke a real 401. */
function spyFetch() {
  const paths: string[] = []
  let stripNext = false
  const wrapped: typeof fetch = (input, init) => {
    const url = new URL(String(input))
    paths.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    const headers = new Headers(init?.headers)
    if (stripNext && headers.has('cookie') && !url.pathname.endsWith('/token/refresh')) {
      stripNext = false
      const kept = headers
        .get('cookie')!
        .split('; ')
        .filter((c) => !/jwt_(hp|s)=/.test(c))
      headers.set('cookie', kept.join('; '))
    }
    return fetch(input, { ...init, headers })
  }
  return {
    fetch: wrapped,
    paths,
    dropJwtOnNextRequest: () => {
      stripNext = true
    },
  }
}

describe('eCamp authentication (live)', () => {
  it('logs in with email and password and reads a protected resource', async () => {
    const client = new EcampClient(parseConfig(env))
    const res = await client.get('/camps', { query: { isPrototype: true } })
    expect(res.status).toBe(200)
  })

  it('refreshes the session through /token/refresh after a 401', async () => {
    const spy = spyFetch()
    const client = new EcampClient(parseConfig(env), { fetch: spy.fetch })
    await client.get('/camps', { query: { isPrototype: true } })

    spy.dropJwtOnNextRequest()
    const res = await client.get('/camps', { query: { isPrototype: true } })

    expect(res.status).toBe(200)
    expect(spy.paths.filter((p) => p.endsWith('/token/refresh'))).toHaveLength(1)
    expect(spy.paths.filter((p) => p.endsWith('/authentication_token'))).toHaveLength(1)
  })

  it('rejects a wrong password with AuthError', async () => {
    const client = new EcampClient(parseConfig({ ...env, ECAMP_PASSWORD: 'definitely-wrong-123' }))
    await expect(client.get('/camps', { query: { isPrototype: true } })).rejects.toBeInstanceOf(
      AuthError,
    )
  })
})
