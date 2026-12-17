import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { parseConfig } from '../../src/config.js'
import { createServer } from '../../src/server.js'
import {
  allPeriods,
  campPayload,
  describeCamp,
  gaps,
  overlapProblem,
  problems,
  resolveTemplate,
} from '../../src/tools/admin.js'

const templates = [
  { id: 't1', title: 'J+S Kurs' },
  { id: 't2', title: 'J+S Lager' },
]

describe('periods of a new camp', () => {
  const main = { start: '2027-04-01', end: '2027-04-10', periodName: 'Hauptlager' }
  const prep = { periodName: 'Vorbereitungstag', start: '2027-03-28', end: '2027-03-28' }

  it('sorts all periods by start and finds overlaps', () => {
    expect(allPeriods({ ...main, more: [prep] }).map((p) => p.periodName)).toEqual([
      'Vorbereitungstag',
      'Hauptlager',
    ])
    expect(overlapProblem(allPeriods({ ...main, more: [prep] }))).toBeUndefined()
    expect(
      overlapProblem(allPeriods({ ...main, more: [{ ...prep, end: '2027-04-01' }] })),
    ).toContain('overlap')
  })

  it('checks the extra periods', () => {
    expect(problems({ more: [{ ...prep, start: 'x' }] })).toHaveLength(1)
    expect(problems({ more: [{ ...prep, end: '2027-03-01' }] })[0]).toContain('must not end')
  })
})

describe('create_camp helpers', () => {
  it('reports invalid values in plain words', () => {
    expect(problems({ title: 'x'.repeat(33) })).toEqual([
      'The title can have at most 32 characters.',
    ])
    expect(problems({ start: '2027-02-30', end: '12.07.2027' })).toEqual([
      'The start date must be a real date like 12.07.2027.',
      'The end date must be a real date like 12.07.2027.',
    ])
    expect(problems({ start: '2027-07-19', end: '2027-07-12' })).toEqual([
      'The end date must not be before the start date.',
    ])
    expect(problems({ title: 'Sola', start: '2027-07-12', end: '2027-07-12' })).toEqual([])
  })

  it('lists what is still missing, and the template only when templates exist', () => {
    expect(gaps({}, templates).map((g) => g.key)).toEqual(['title', 'start', 'end', 'template'])
    expect(
      gaps({ title: 'a', start: '2027-07-12', end: '2027-07-13', periodName: 'p' }, []),
    ).toEqual([])
    expect(
      gaps({ title: 'a', start: 'x', end: 'y', periodName: 'p', template: 'none' }, templates),
    ).toEqual([])
  })

  it('resolves a template by name, or none', () => {
    expect(resolveTemplate('j+s kurs', templates)).toEqual(templates[0])
    expect(resolveTemplate('lager', templates)).toEqual(templates[1])
    expect(resolveTemplate('None', templates)).toBeNull()
    expect(() => resolveTemplate('j+s', templates)).toThrow(/several templates/)
    expect(() => resolveTemplate('x', templates)).toThrow(/No template matches "x"/)
  })

  it('builds the payload and the summary', () => {
    const draft = {
      title: 'Sola 2027',
      start: '2027-07-12',
      end: '2027-07-19',
      periodName: 'Hauptlager',
      motto: 'Piraten',
    }
    expect(campPayload(draft, '/api/camps/t1')).toEqual({
      title: 'Sola 2027',
      motto: 'Piraten',
      printYSLogoOnPicasso: false,
      campPrototype: '/api/camps/t1',
      periods: [{ description: 'Hauptlager', start: '2027-07-12', end: '2027-07-19' }],
    })
    expect(campPayload(draft, null)).not.toHaveProperty('campPrototype')
    const text = describeCamp(draft, templates[0] ?? null, true)
    expect(text).toContain('Dates: 12.07.2027 – 19.07.2027 (8 days)')
    expect(text).toContain('Template: J+S Kurs')
    expect(text).toContain('you already have a camp with this title.')
  })
})

// --- through the MCP protocol ---------------------------------------------------------------

const ME = '/api/users/u1'
const token = (payload: unknown): string => {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${enc({ alg: 'RS256' })}.${enc(payload)}`
}
const collection = (items: unknown[]) => ({
  totalItems: items.length,
  _embedded: { items },
})

let open: Client | undefined
afterEach(async () => {
  await open?.close()
  open = undefined
})

interface Setup {
  /** Handler for the elicitation form; the client announces the capability only when given. */
  ask?: (message: string, properties: string[]) => { action: string; content?: object }
  readOnly?: boolean
  allowedCamps?: string
}

async function connect({ ask, readOnly, allowedCamps }: Setup = {}) {
  const posts: { path: string; body: unknown }[] = []
  const fetchStub: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (init?.method === 'POST') {
      posts.push({ path: url.pathname, body: JSON.parse(String(init.body)) })
      return Response.json(
        {
          id: 'new1',
          title: 'Sola 2027',
          shortTitle: null,
          motto: null,
          isPrototype: false,
          _links: { self: { href: '/api/camps/new1' } },
        },
        { status: 201 },
      )
    }
    if (url.pathname === '/api/camps') {
      return Response.json(
        collection(
          url.searchParams.get('isPrototype')
            ? [
                { id: 't1', title: 'J+S Kurs', isPrototype: true, _links: {} },
                { id: 't2', title: 'J+S Lager', isPrototype: true, _links: {} },
              ]
            : [
                {
                  id: 'c1',
                  title: 'Existing',
                  shortTitle: null,
                  motto: null,
                  isPrototype: false,
                  _links: { self: { href: '/api/camps/c1' } },
                },
              ],
        ),
      )
    }
    if (url.pathname === '/api/categories') {
      return Response.json(collection([{ id: 'k1', short: 'LS', name: 'Lagersport' }]))
    }
    return Response.json(collection([]))
  }
  const config = parseConfig({
    ECAMP_API_URL: 'http://localhost:3000/api',
    ECAMP_CONFIRM_WRITES: 'true',
    ECAMP_JWT_HP: token({ user: ME }),
    ECAMP_JWT_S: 's',
    ECAMP_COOKIE_PREFIX: 'localhost_',
    ...(readOnly ? { ECAMP_READ_ONLY: 'true' } : {}),
    ...(allowedCamps ? { ECAMP_ALLOWED_CAMPS: allowedCamps } : {}),
  })
  const server = createServer(config, { fetch: fetchStub })
  const client = new Client(
    { name: 'test', version: '0.0.0' },
    { capabilities: ask ? { elicitation: {} } : {} },
  )
  const asked: { message: string; properties: string[] }[] = []
  if (ask) {
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      const params = request.params as {
        message: string
        requestedSchema: { properties: Record<string, unknown> }
      }
      const properties = Object.keys(params.requestedSchema.properties)
      asked.push({ message: params.message, properties })
      return ask(params.message, properties) as never
    })
  }
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  open = client
  const call = async (args: Record<string, unknown>) => {
    const result = await client.callTool({ name: 'create_camp', arguments: args })
    const text = (result.content as { text: string }[])[0]!.text
    return { isError: Boolean(result.isError), text }
  }
  return { client, call, posts, asked }
}

const full = {
  title: 'Sola 2027',
  start: '2027-07-12',
  end: '2027-07-19',
  periodName: 'Hauptlager',
  template: 'J+S Kurs',
}

describe('create_camp', () => {
  it('is not registered in read-only mode', async () => {
    const { client } = await connect({ readOnly: true })
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).not.toContain('create_camp')
  })

  it('without form support: asks in the chat for missing details, then previews, then creates', async () => {
    const { call, posts } = await connect()
    const missing = await call({ title: 'Sola 2027' })
    expect(missing.isError).toBe(false)
    expect(missing.text).toContain('Not created yet. Ask the user for:')
    expect(missing.text).toContain('first day')
    expect(missing.text).toContain('"J+S Kurs", "J+S Lager", "none"')

    const preview = await call(full)
    expect(preview.text).toContain('Not created yet.')
    expect(preview.text).toContain('Dates: 12.07.2027 – 19.07.2027 (8 days)')
    expect(posts).toHaveLength(0)

    const done = await call({ ...full, confirm: true })
    expect(done.isError).toBe(false)
    expect(done.text).toContain('Camp created.')
    expect(done.text).toContain('LS Lagersport')
    expect(done.text).not.toContain('"id"')
    expect(posts).toEqual([
      {
        path: '/api/camps',
        body: {
          title: 'Sola 2027',
          printYSLogoOnPicasso: false,
          campPrototype: '/api/camps/t1',
          periods: [{ description: 'Hauptlager', start: '2027-07-12', end: '2027-07-19' }],
        },
      },
    ])
  })

  it('with form support: asks for missing details and for the confirmation in forms', async () => {
    const { call, posts, asked } = await connect({
      ask: (_message, properties) =>
        properties.includes('confirm')
          ? { action: 'accept', content: { confirm: true } }
          : {
              action: 'accept',
              content: {
                start: '12.07.2027',
                end: '19.07.2027',
                template: 'none',
              },
            },
    })
    const done = await call({ title: 'Sola 2027' })
    expect(done.text).toContain('Camp created.')
    expect(asked.map((a) => a.properties)).toEqual([['start', 'end', 'template'], ['confirm']])
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).not.toHaveProperty('campPrototype')
  })

  it('with form support, the form decides: confirm in the input does not skip it', async () => {
    const { call, posts } = await connect({ ask: () => ({ action: 'decline' }) })
    const result = await call({ ...full, confirm: true })
    expect(result.text).toBe('Cancelled. Nothing was created.')
    expect(posts).toHaveLength(0)
  })

  it('names the period "Hauptlager" unless the user gave a name, without asking', async () => {
    const { call, posts } = await connect()
    const withoutName: Record<string, unknown> = { ...full }
    delete withoutName.periodName
    const preview = await call(withoutName)
    expect(preview.text).toContain('Period: Hauptlager')
    expect(preview.text).not.toContain('Ask the user')
    await call({ ...withoutName, confirm: true })
    await call({ ...full, periodName: 'Pfingstlager', confirm: true })
    expect(
      posts.map((p) => (p.body as { periods: { description: string }[] }).periods[0]?.description),
    ).toEqual(['Hauptlager', 'Pfingstlager'])
  })

  it('creates a camp with a preparation day as a second period', async () => {
    const { call, posts } = await connect()
    const args = {
      title: 'Wandern 2027',
      motto: 'Zermatt',
      start: '01.04.2027',
      end: '10.04.2027',
      template: 'J+S Kurs',
      morePeriods: [{ name: 'Vorbereitungstag', start: '28.03.2027' }],
    }
    const preview = await call(args)
    expect(preview.text).toContain('Period: Vorbereitungstag\nDates: 28.03.2027 (1 day)')
    expect(preview.text).toContain('Period: Hauptlager\nDates: 01.04.2027 – 10.04.2027 (10 days)')
    const done = await call({ ...args, confirm: true })
    expect(done.text).toContain('"morePeriods"')
    expect((posts[0]?.body as { periods: unknown[] }).periods).toEqual([
      { description: 'Vorbereitungstag', start: '2027-03-28', end: '2027-03-28' },
      { description: 'Hauptlager', start: '2027-04-01', end: '2027-04-10' },
    ])
  })

  it('refuses overlapping or invalid extra periods', async () => {
    const { call, posts } = await connect()
    const overlap = await call({
      ...full,
      morePeriods: [{ name: 'Vorlager', start: '2027-07-10', end: '2027-07-13' }],
      confirm: true,
    })
    expect(overlap.text).toContain('overlap')
    const bad = await call({ ...full, morePeriods: [{ name: 'x', start: 'gestern' }] })
    expect(bad.isError).toBe(true)
    expect(posts).toHaveLength(0)
  })

  it('rejects invalid values with a plain message', async () => {
    const { call, posts } = await connect()
    const result = await call({ ...full, end: '2027-07-01' })
    expect(result.isError).toBe(true)
    expect(result.text).toBe('The end date must not be before the start date.')
    expect(posts).toHaveLength(0)
  })

  it('names the template choices when the template is unknown', async () => {
    const { call } = await connect()
    const result = await call({ ...full, template: 'zzz', confirm: true })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('Templates: "J+S Kurs", "J+S Lager", or "none"')
  })

  it('mentions an existing camp with the same title', async () => {
    const { call } = await connect()
    const result = await call({ ...full, title: 'Existing' })
    expect(result.text).toContain('you already have a camp with this title.')
  })

  it('is blocked when only certain camps may be changed', async () => {
    const { call, posts } = await connect({ allowedCamps: 'c1' })
    const result = await call({ ...full, confirm: true })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('Changes are not allowed in this setup')
    expect(posts).toHaveLength(0)
  })
})
