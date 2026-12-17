import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { parseConfig } from '../../src/config.js'
import { createServer } from '../../src/server.js'
import {
  categoryProblems,
  colorName,
  resolveCategory,
  toHex,
  toNumbering,
} from '../../src/tools/categories.js'

const ls = { id: 'k1', short: 'LS', name: 'Lagersport', color: '#4DBB52', numberingStyle: '1' }
const lp = { id: 'k2', short: 'LP', name: 'Lagerprogramm', color: '#1E88E5', numberingStyle: 'A' }

describe('category helpers', () => {
  it('maps colours and numbering both ways', () => {
    expect(toHex('green')).toBe('#4DBB52')
    expect(toHex('#abcdef')).toBe('#ABCDEF')
    expect(toHex('teal')).toBeUndefined()
    expect(colorName('#4dbb52')).toBe('Green')
    expect(colorName('#123456')).toBe('#123456')
    expect(toNumbering('Capital Letters')).toBe('A')
    expect(toNumbering('x')).toBeUndefined()
  })

  it('finds a category by name, short name or part of the name', () => {
    expect(resolveCategory('ls', [ls, lp])).toBe(ls)
    expect(resolveCategory('lagersport', [ls, lp])).toBe(ls)
    expect(resolveCategory('programm', [ls, lp])).toBe(lp)
    expect(() => resolveCategory('lager', [ls, lp])).toThrow(/several categories/)
    expect(() => resolveCategory('x', [ls, lp])).toThrow(/No category matches/)
  })

  it('reports problems in plain words', () => {
    expect(categoryProblems({ name: 'x'.repeat(33), color: 'teal' })).toHaveLength(2)
    expect(categoryProblems({ name: 'ok', short: 'ok', color: 'red', numbering: 'none' })).toEqual(
      [],
    )
  })
})

const token = (payload: unknown): string => {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${enc({ alg: 'RS256' })}.${enc(payload)}`
}
const collection = (items: unknown[]) => ({ totalItems: items.length, _embedded: { items } })

let open: Client | undefined
afterEach(async () => {
  await open?.close()
  open = undefined
})

async function connect() {
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = []
  const fetchStub: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      writes.push({ method: init.method, path: url.pathname, body })
      return Response.json({ ...ls, ...body })
    }
    if (url.pathname === '/api/camps') {
      return Response.json(
        collection([{ id: 'c1', title: 'Sola 2027', isPrototype: false, _links: {} }]),
      )
    }
    if (url.pathname === '/api/categories') return Response.json(collection([ls, lp]))
    return Response.json(collection([]))
  }
  const config = parseConfig({
    ECAMP_API_URL: 'http://localhost:3000/api',
    ECAMP_CONFIRM_WRITES: 'true',
    ECAMP_JWT_HP: token({ user: '/api/users/u1' }),
    ECAMP_JWT_S: 's',
    ECAMP_COOKIE_PREFIX: 'localhost_',
  })
  const server = createServer(config, { fetch: fetchStub })
  const client = new Client({ name: 'test', version: '0.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  open = client
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args })
    return {
      isError: Boolean(result.isError),
      text: (result.content as { text: string }[])[0]!.text,
    }
  }
  return { call, writes }
}

describe('add_category', () => {
  it('previews, then adds on confirm', async () => {
    const { call, writes } = await connect()
    const args = { camp: 'Sola 2027', name: 'Essen', short: 'ES', color: 'orange' }
    expect((await call('add_category', args)).text).toContain('Colour: Orange')
    expect(writes).toHaveLength(0)
    const done = await call('add_category', { ...args, confirm: true })
    expect(done.text).toContain('Category added.')
    expect(writes[0]).toMatchObject({
      method: 'POST',
      path: '/api/categories',
      body: {
        camp: '/api/camps/c1',
        name: 'Essen',
        short: 'ES',
        color: '#FB8C00',
        numberingStyle: '1',
      },
    })
  })

  it('asks for missing details in the chat and refuses unknown colours', async () => {
    const { call } = await connect()
    expect((await call('add_category', { camp: 'Sola 2027', name: 'Essen' })).text).toContain(
      'Ask the user for: the short name',
    )
    expect((await call('add_category', { name: 'E', short: 'E', color: 'teal' })).isError).toBe(
      true,
    )
  })
})

describe('update_category', () => {
  it('shows the differences and sends only those', async () => {
    const { call, writes } = await connect()
    const args = { camp: 'Sola 2027', category: 'LS', color: 'blue', name: 'Lagersport' }
    const preview = await call('update_category', args)
    expect(preview.text).toContain('Colour: Green → Blue')
    expect(preview.text).not.toContain('Name:')
    await call('update_category', { ...args, confirm: true })
    expect(writes).toEqual([
      { method: 'PATCH', path: '/api/categories/k1', body: { color: '#1E88E5' } },
    ])
  })

  it('reports unchanged values and asks for the new value', async () => {
    const { call } = await connect()
    const same = await call('update_category', { camp: 'Sola 2027', category: 'LS', short: 'LS' })
    expect(same.text).toContain('already has these values')
    const ask = await call('update_category', {
      camp: 'Sola 2027',
      category: 'LS',
      askFor: ['color'],
    })
    expect(ask.text).toContain('Ask the user for: the new colour')
  })
})
