import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { parseConfig } from '../../src/config.js'
import { createServer } from '../../src/server.js'
import { describePeriod, overlapping } from '../../src/tools/periods.js'

const existing = [{ description: 'Hauptlager', start: '2027-07-12', end: '2027-07-19' }]

describe('add_period helpers', () => {
  it('finds overlapping periods, also touching ones', () => {
    expect(overlapping(existing, '2027-07-19', '2027-07-20')).toBe(existing[0])
    expect(overlapping(existing, '2027-07-01', '2027-07-12')).toBe(existing[0])
    expect(overlapping(existing, '2027-07-20', '2027-07-22')).toBeUndefined()
    expect(overlapping(existing, '2027-07-01', '2027-07-11')).toBeUndefined()
  })

  it('describes the period', () => {
    expect(
      describePeriod(
        'Sola 2027',
        { periodName: 'Nachlager', start: '2027-08-20', end: '2027-08-22' },
        1,
      ),
    ).toBe(
      'Camp: Sola 2027\n\nPeriod: Nachlager\nDates: 20.08.2027 – 22.08.2027 (3 days)\n\nThe camp has 1 period so far.',
    )
  })
})

// --- through the MCP protocol ---------------------------------------------------------------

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

async function connect(
  options: {
    ask?: (message: string, properties: string[]) => { action: string; content?: object }
    allowedCamps?: string
  } = {},
) {
  const posts: { path: string; body: unknown }[] = []
  const fetchStub: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      posts.push({ path: url.pathname, body })
      return Response.json({ id: 'p2', ...body }, { status: 201 })
    }
    if (url.pathname === '/api/camps') {
      return Response.json(
        collection([
          {
            id: 'c1',
            title: 'Sola 2027',
            shortTitle: null,
            motto: null,
            isPrototype: false,
            _links: { self: { href: '/api/camps/c1' } },
          },
        ]),
      )
    }
    if (url.pathname === '/api/periods') {
      return Response.json(
        collection([
          {
            id: 'p1',
            description: 'Hauptlager',
            start: '2027-07-12',
            end: '2027-07-19',
            _links: { camp: { href: '/api/camps/c1' } },
          },
        ]),
      )
    }
    return Response.json(collection([]))
  }
  const config = parseConfig({
    ECAMP_API_URL: 'http://localhost:3000/api',
    ECAMP_CONFIRM_WRITES: 'true',
    ECAMP_JWT_HP: token({ user: '/api/users/u1' }),
    ECAMP_JWT_S: 's',
    ECAMP_COOKIE_PREFIX: 'localhost_',
    ...(options.allowedCamps ? { ECAMP_ALLOWED_CAMPS: options.allowedCamps } : {}),
  })
  const server = createServer(config, { fetch: fetchStub })
  const client = new Client(
    { name: 'test', version: '0.0.0' },
    { capabilities: options.ask ? { elicitation: {} } : {} },
  )
  const asked: { message: string; properties: string[] }[] = []
  if (options.ask) {
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      const params = request.params as {
        message: string
        requestedSchema: { properties: Record<string, unknown> }
      }
      const properties = Object.keys(params.requestedSchema.properties)
      asked.push({ message: params.message, properties })
      return options.ask!(params.message, properties) as never
    })
  }
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  open = client
  const call = async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: 'add_period', arguments: args })
    return {
      isError: Boolean(result.isError),
      text: (result.content as { text: string }[])[0]!.text,
    }
  }
  return { call, posts, asked }
}

const full = {
  camp: 'Sola 2027',
  periodName: 'Nachlager',
  start: '2027-08-20',
  end: '2027-08-22',
}

describe('add_period', () => {
  it('without form support: asks in the chat, previews, then adds on confirm', async () => {
    const { call, posts } = await connect()
    const missing = await call({})
    expect(missing.text).toContain(
      'Not added yet. Ask the user for: which camp: "Sola 2027 (2027-07-12)"',
    )
    expect(missing.text).toContain('the first day of the period')

    const preview = await call(full)
    expect(preview.text).toContain('Dates: 20.08.2027 – 22.08.2027 (3 days)')
    expect(preview.text).toContain('The camp has 1 period so far.')
    expect(posts).toHaveLength(0)

    const done = await call({ ...full, confirm: true })
    expect(done.text).toContain('Period added.')
    expect(done.text).toContain('"periodsInCamp": 2')
    expect(posts).toEqual([
      {
        path: '/api/periods',
        body: {
          camp: '/api/camps/c1',
          description: 'Nachlager',
          start: '2027-08-20',
          end: '2027-08-22',
        },
      },
    ])
  })

  it('asks the camp and the details in one form, then confirms in a form', async () => {
    const { call, posts, asked } = await connect({
      ask: (_message, properties) =>
        properties.includes('camp')
          ? {
              action: 'accept',
              content: {
                camp: 'Sola 2027 (2027-07-12)',
                periodName: 'Nachlager',
                start: '20.08.2027',
                end: '22.08.2027',
              },
            }
          : { action: 'accept', content: { confirm: true } },
    })
    const done = await call({})
    expect(done.text).toContain('Period added.')
    expect(asked.map((a) => a.properties)).toEqual([
      ['camp', 'periodName', 'start', 'end'],
      ['confirm'],
    ])
    expect(posts).toHaveLength(1)
  })

  it('refuses overlapping or invalid days, and a declined form adds nothing', async () => {
    const { call, posts } = await connect({ ask: () => ({ action: 'decline' }) })
    const overlap = await call({ ...full, start: '2027-07-18', end: '2027-07-25', confirm: true })
    expect(overlap.isError).toBe(true)
    expect(overlap.text).toContain('overlap the period "Hauptlager" (12.07.2027 – 19.07.2027)')
    expect((await call({ ...full, end: '2027-08-01' })).text).toBe(
      'The end date must not be before the start date.',
    )
    expect((await call({ ...full, confirm: true })).text).toBe('Cancelled. Nothing was added.')
    expect(posts).toHaveLength(0)
  })

  it('respects ECAMP_ALLOWED_CAMPS', async () => {
    const { call, posts } = await connect({ allowedCamps: 'other' })
    const result = await call({ ...full, confirm: true })
    expect(result.isError).toBe(true)
    expect(posts).toHaveLength(0)
  })
})
