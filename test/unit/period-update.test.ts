import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Period } from '../../src/client/types.js'
import { parseConfig } from '../../src/config.js'
import { createServer } from '../../src/server.js'
import { entriesOutside, periodChanges, resolvePeriod } from '../../src/tools/period-update.js'

const main = { id: 'p1', description: 'Hauptlager', start: '2027-07-12', end: '2027-07-19' }
const after = { id: 'p2', description: 'Nachlager', start: '2027-08-20', end: '2027-08-22' }

describe('update_period helpers', () => {
  it('finds a period by name, by one of its days, or by part of its name', () => {
    const periods = [main, after]
    expect(resolvePeriod('hauptlager', periods)).toBe(main)
    expect(resolvePeriod('22.08.2027', periods)).toBe(after)
    expect(resolvePeriod('nach', periods)).toBe(after)
    expect(() => resolvePeriod('lager', periods)).toThrow(/several periods/)
    expect(() => resolvePeriod('x', periods)).toThrow(/No period matches "x"/)
  })

  it('lists only what differs', () => {
    expect(
      periodChanges(main as Period, { periodName: 'Hauptlager', start: '2027-07-19' }),
    ).toEqual([{ label: 'First day', before: '12.07.2027', after: '19.07.2027' }])
  })

  it('counts activities that end up outside the period', () => {
    const entries = [{ start: '2027-07-12T09:00:00+00:00', end: '2027-07-12T10:00:00+00:00' }]
    const next = { start: '2027-07-19', end: '2027-07-26' }
    expect(entriesOutside(entries, main, next, true)).toBe(0)
    expect(entriesOutside(entries, main, next, false)).toBe(1)
    expect(entriesOutside(entries, main, { start: '2027-07-12', end: '2027-07-12' }, false)).toBe(0)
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
    confirmWrites?: boolean
    entries?: { start: string; end: string }[]
    ask?: (message: string, properties: string[]) => { action: string; content?: object }
  } = {},
) {
  const patches: { path: string; body: unknown }[] = []
  const fetchStub: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      patches.push({ path: url.pathname, body })
      return Response.json({ ...main, ...body })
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
            _links: {},
          },
        ]),
      )
    }
    if (url.pathname === '/api/periods') {
      return Response.json(
        collection(
          [main, after].map((p) => ({ ...p, _links: { camp: { href: '/api/camps/c1' } } })),
        ),
      )
    }
    if (url.pathname === '/api/schedule_entries') {
      return Response.json(collection(options.entries ?? []))
    }
    return Response.json(collection([]))
  }
  const config = parseConfig({
    ECAMP_API_URL: 'http://localhost:3000/api',
    ECAMP_CONFIRM_WRITES: String(options.confirmWrites ?? true),
    ECAMP_JWT_HP: token({ user: '/api/users/u1' }),
    ECAMP_JWT_S: 's',
    ECAMP_COOKIE_PREFIX: 'localhost_',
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
    const result = await client.callTool({ name: 'update_period', arguments: args })
    return {
      isError: Boolean(result.isError),
      text: (result.content as { text: string }[])[0]!.text,
    }
  }
  return { call, patches, asked }
}

const entry = { start: '2027-07-12T09:00:00+00:00', end: '2027-07-12T10:00:00+00:00' }

describe('update_period', () => {
  it('without form support: previews, then changes on confirm', async () => {
    const { call, patches } = await connect()
    const args = { camp: 'Sola 2027', period: 'Hauptlager', periodName: 'Sommerlager' }
    const preview = await call(args)
    expect(preview.text).toContain('Name: Hauptlager → Sommerlager')
    expect(patches).toHaveLength(0)
    const done = await call({ ...args, confirm: true })
    expect(done.text).toContain('Period changed.')
    expect(patches).toEqual([{ path: '/api/periods/p1', body: { description: 'Sommerlager' } }])
  })

  it('asks which period when the camp has several and none was named', async () => {
    const { call } = await connect()
    const result = await call({ camp: 'Sola 2027', periodName: 'X' })
    expect(result.text).toContain(
      'Ask the user which period: "Hauptlager (12.07.2027 – 19.07.2027)"',
    )
  })

  it('asks the camp and the missing value in one form, then the period and confirmation', async () => {
    const { call, patches, asked } = await connect({
      ask: (_message, properties) =>
        properties.includes('camp')
          ? { action: 'accept', content: { camp: 'Sola 2027 (2027-07-12)', start: '19.07.2027' } }
          : properties.includes('period')
            ? { action: 'accept', content: { period: 'Hauptlager (12.07.2027 – 19.07.2027)' } }
            : { action: 'accept', content: { confirm: true } },
    })
    const done = await call({ askFor: ['start'], end: '2027-07-26' })
    expect(done.text).toContain('Period changed.')
    expect(asked.map((a) => a.properties)).toEqual([['camp', 'start'], ['period'], ['confirm']])
    expect(patches[0]?.body).toEqual({ start: '2027-07-19', end: '2027-07-26' })
  })

  it('asks whether the activities move along when the first day changes', async () => {
    const args = { camp: 'Sola 2027', period: 'Hauptlager', start: '2027-07-19', end: '2027-07-26' }
    const chat = await connect({ entries: [entry] })
    const question = await chat.call(args)
    expect(question.text).toContain('1 activities are scheduled')
    expect(question.text).toContain('moveProgramme')
    expect(chat.patches).toHaveLength(0)

    const { call, patches, asked } = await connect({
      entries: [entry],
      ask: () => ({ action: 'accept', content: { confirm: true, moveProgramme: true } }),
    })
    const done = await call(args)
    expect(done.text).toContain('"activities": "moved along"')
    expect(asked[0]?.properties).toEqual(['confirm', 'moveProgramme'])
    expect(patches[0]?.body).toEqual({
      start: '2027-07-19',
      end: '2027-07-26',
      moveScheduleEntries: true,
    })
  })

  it('without confirmation only asks whether the activities move along', async () => {
    const { call, patches, asked } = await connect({
      entries: [entry],
      confirmWrites: false,
      ask: () => ({ action: 'accept', content: { moveProgramme: false } }),
    })
    const done = await call({
      camp: 'Sola 2027',
      period: 'Hauptlager',
      start: '2027-07-19',
      end: '2027-07-26',
    })
    expect(asked[0]?.properties).toEqual(['moveProgramme'])
    expect(done.isError).toBe(true) // the activities would end up outside the new days
    expect(patches).toHaveLength(0)

    const plain = await connect({ confirmWrites: false })
    const renamed = await plain.call({
      camp: 'Sola 2027',
      period: 'Hauptlager',
      periodName: 'Sommerlager',
    })
    expect(renamed.text).toContain('Period changed.')
    expect(plain.patches).toHaveLength(1)
  })

  it('keeps the activities on their dates when told so, and refuses days that exclude them', async () => {
    const { call, patches } = await connect({ entries: [entry] })
    const base = { camp: 'Sola 2027', period: 'Hauptlager', start: '2027-07-19', end: '2027-07-26' }
    expect((await call({ ...base, moveProgramme: false, confirm: true })).isError).toBe(true)
    expect(patches).toHaveLength(0)
    const moved = await call({ ...base, moveProgramme: true, confirm: true })
    expect(moved.text).toContain('Period changed.')
    expect(patches[0]?.body).toMatchObject({ moveScheduleEntries: true })
  })

  it('refuses days that overlap another period and unchanged values', async () => {
    const { call, patches } = await connect()
    const overlap = await call({
      camp: 'Sola 2027',
      period: 'Hauptlager',
      end: '2027-08-21',
      confirm: true,
    })
    expect(overlap.isError).toBe(true)
    expect(overlap.text).toContain('overlap')
    const same = await call({ camp: 'Sola 2027', period: 'Hauptlager', end: '2027-07-19' })
    expect(same.text).toContain('already has these values')
    expect(patches).toHaveLength(0)
  })
})
