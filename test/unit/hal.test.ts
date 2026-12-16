import { describe, expect, it } from 'vitest'
import { parseConfig } from '../../src/config.js'
import { EcampClient } from '../../src/client/http.js'
import {
  HalClient,
  IriMapper,
  embeddedMany,
  embeddedOne,
  iriId,
  linkHref,
  linkHrefs,
} from '../../src/client/hal.js'
import { readUserIri } from '../../src/client/jwt.js'
import { AuthError } from '../../src/client/errors.js'

const API = 'http://localhost:3000/api'

function token(payload: unknown): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${enc({ alg: 'RS256' })}.${enc(payload)}`
}

function setup(routes: Record<string, unknown>, apiUrl = API) {
  const requested: string[] = []
  const fetchStub: typeof fetch = async (input) => {
    const url = new URL(String(input))
    const key = url.pathname + url.search
    requested.push(key)
    const body = routes[key]
    if (body === undefined) return new Response('{}', { status: 404 })
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/hal+json' },
    })
  }
  const config = parseConfig({
    ECAMP_API_URL: apiUrl,
    ECAMP_JWT_HP: token({ user: '/api/users/u1' }),
    ECAMP_JWT_S: 's',
    ECAMP_COOKIE_PREFIX: 'localhost_',
  })
  const client = new EcampClient(config, { fetch: fetchStub })
  return { hal: new HalClient(client, apiUrl), client, requested }
}

describe('link helpers', () => {
  const res = {
    _links: {
      self: { href: '/api/camps/a' },
      sharedBy: null,
      items: [{ href: '/api/x/1' }, { href: '/api/x/2' }],
    },
  }

  it('reads single links and ignores null or list-valued ones', () => {
    expect(linkHref(res, 'self')).toBe('/api/camps/a')
    expect(linkHref(res, 'sharedBy')).toBeUndefined()
    expect(linkHref(res, 'items')).toBeUndefined()
    expect(linkHref(res, 'missing')).toBeUndefined()
    expect(linkHref({}, 'self')).toBeUndefined()
  })

  it('reads link lists', () => {
    expect(linkHrefs(res, 'items')).toEqual(['/api/x/1', '/api/x/2'])
    expect(linkHrefs(res, 'self')).toEqual(['/api/camps/a'])
    expect(linkHrefs(res, 'sharedBy')).toEqual([])
  })
})

describe('embedded helpers', () => {
  const res = {
    _embedded: { progressLabel: { id: 'p' }, scheduleEntries: [{ id: 'a' }, { id: 'b' }] },
  }

  it('returns a single embedded resource, not a list', () => {
    expect(embeddedOne(res, 'progressLabel')).toEqual({ id: 'p' })
    expect(embeddedOne(res, 'scheduleEntries')).toBeUndefined()
  })

  it('returns lists, wrapping singles and defaulting to empty', () => {
    expect(embeddedMany(res, 'scheduleEntries')).toHaveLength(2)
    expect(embeddedMany(res, 'progressLabel')).toEqual([{ id: 'p' }])
    expect(embeddedMany(res, 'nope')).toEqual([])
    expect(embeddedMany({}, 'nope')).toEqual([])
  })
})

describe('iriId', () => {
  it.each([
    ['/api/camps/0969e3c95dfc', '0969e3c95dfc'],
    ['/api/camps/0969e3c95dfc/', '0969e3c95dfc'],
    ['/api/content_node/column_layouts/72955311ccf8', '72955311ccf8'],
    ['/api/periods/abc?x=1#y', 'abc'],
  ])('%s -> %s', (iri, id) => {
    expect(iriId(iri)).toBe(id)
  })

  it('rejects empty input', () => {
    expect(() => iriId('')).toThrow()
  })
})

describe('IriMapper', () => {
  const m = new IriMapper(API)

  it('maps IRIs to API paths, keeping the query', () => {
    expect(m.toApiPath('/api/camps/a')).toBe('/camps/a')
    expect(m.toApiPath('/api/activities?camp=%2Fapi%2Fcamps%2Fa')).toBe(
      '/activities?camp=%2Fapi%2Fcamps%2Fa',
    )
    expect(m.toApiPath('/api')).toBe('/')
  })

  it('accepts absolute URLs of the same origin', () => {
    expect(m.toApiPath('http://localhost:3000/api/camps/a')).toBe('/camps/a')
  })

  it.each(['http://evil.example/api/camps/a', '/other/camps/a', '/apiary/camps'])(
    'rejects %s',
    (href) => {
      expect(() => m.toApiPath(href)).toThrow(/outside the eCamp API/)
    },
  )

  it('maps API paths back to IRIs', () => {
    expect(m.toIri('/camps/a')).toBe('/api/camps/a')
  })

  it('works when the API lives at the origin root', () => {
    const root = new IriMapper('https://ecamp.example.org/')
    expect(root.toApiPath('/camps/a')).toBe('/camps/a')
    expect(root.toIri('/camps/a')).toBe('/camps/a')
  })
})

describe('HalClient.getCollection', () => {
  const item = (id: string) => ({ id, _links: { self: { href: `/api/camps/${id}` } } })

  it('returns embedded items and the total', async () => {
    const { hal } = setup({
      '/api/camps?isPrototype=true': {
        _links: { self: { href: '/api/camps' }, items: [{ href: '/api/camps/a' }] },
        totalItems: 1,
        _embedded: { items: [item('a')] },
      },
    })
    const result = await hal.getCollection('/camps', { isPrototype: true })
    expect(result.items.map((i) => i.id)).toEqual(['a'])
    expect(result.totalItems).toBe(1)
  })

  it('handles empty collections', async () => {
    const { hal } = setup({
      '/api/camps': { _links: { self: { href: '/api/camps' } }, totalItems: 0 },
    })
    expect(await hal.getCollection('/camps')).toEqual({ items: [], totalItems: 0 })
  })

  it('follows next links across pages', async () => {
    const { hal, requested } = setup({
      '/api/camps': {
        totalItems: 3,
        _links: { next: { href: '/api/camps?page=2' } },
        _embedded: { items: [item('a'), item('b')] },
      },
      '/api/camps?page=2': { totalItems: 3, _embedded: { items: [item('c')] } },
    })
    const result = await hal.getCollection('/camps')
    expect(result.items.map((i) => i.id)).toEqual(['a', 'b', 'c'])
    expect(result.totalItems).toBe(3)
    expect(requested).toEqual(['/api/camps', '/api/camps?page=2'])
  })

  it('accepts an IRI instead of an API path', async () => {
    const { hal, requested } = setup({
      '/api/activities?camp=%2Fapi%2Fcamps%2Fa': { totalItems: 0 },
    })
    await hal.getCollection('/api/activities?camp=%2Fapi%2Fcamps%2Fa')
    expect(requested).toEqual(['/api/activities?camp=%2Fapi%2Fcamps%2Fa'])
  })

  it('throws instead of fetching items one by one when they are not embedded', async () => {
    const { hal } = setup({
      '/api/camps': { totalItems: 1, _links: { items: [{ href: '/api/camps/a' }] } },
    })
    await expect(hal.getCollection('/camps')).rejects.toThrow(/does not embed/)
  })

  it('stops on a paging loop', async () => {
    const { hal } = setup({
      '/api/camps': { _links: { next: { href: '/api/camps' } }, _embedded: { items: [] } },
    })
    await expect(hal.getCollection('/camps')).rejects.toThrow(/did not terminate/)
  })

  it('refuses next links that leave the API', async () => {
    const { hal } = setup({
      '/api/camps': {
        _links: { next: { href: 'http://evil.example/api/camps?page=2' } },
        _embedded: { items: [] },
      },
    })
    await expect(hal.getCollection('/camps')).rejects.toThrow(/outside the eCamp API/)
  })
})

describe('HalClient.getResource', () => {
  it('fetches by IRI', async () => {
    const { hal } = setup({ '/api/camps/a': { id: 'a', title: 'T' } })
    expect(await hal.getResource('/api/camps/a')).toMatchObject({ id: 'a' })
  })
})

describe('current user', () => {
  it('reads the user IRI from the session cookie', async () => {
    const { client } = setup({})
    expect(await client.currentUserIri()).toBe('/api/users/u1')
  })

  it.each([
    ['not a jwt', 'garbage'],
    ['bad payload', 'a.!!!.c'],
    ['no user', token({ roles: [] })],
    ['wrong user shape', token({ user: 'someone' })],
  ])('rejects a token with %s', (_name, value) => {
    expect(() => readUserIri(value)).toThrow(AuthError)
  })
})
