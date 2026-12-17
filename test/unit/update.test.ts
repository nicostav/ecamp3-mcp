import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Camp } from '../../src/client/types.js'
import { parseConfig } from '../../src/config.js'
import { createServer } from '../../src/server.js'
import { changesFor, describeChanges, editProblems, patchBody } from '../../src/tools/update.js'

const camp = (extra: Partial<Camp> = {}): Camp =>
  ({
    id: 'c1',
    title: 'Sola 2027',
    shortTitle: null,
    motto: 'Piraten',
    isPrototype: false,
    addressCity: 'Bern',
    _links: { self: { href: '/api/camps/c1' } },
    ...extra,
  }) as Camp

describe('update_camp helpers', () => {
  it('finds problems in the new values', () => {
    expect(editProblems({ title: ' ' })).toEqual(['The title can not be empty.'])
    expect(editProblems({ title: 'x'.repeat(33), organizer: 'y'.repeat(65) })).toEqual([
      'The title must have at most 32 characters (it has 33).',
      'The organizer must have at most 64 characters (it has 65).',
    ])
    expect(editProblems({ motto: '' })).toEqual([])
  })

  it('lists only the values that differ; an empty string clears', () => {
    const changes = changesFor(camp(), {
      title: 'Sola 2027',
      motto: 'Weltraum',
      city: '',
      street: '',
    })
    expect(changes.map((c) => [c.key, c.before, c.after])).toEqual([
      ['motto', 'Piraten', 'Weltraum'],
      ['city', 'Bern', null],
    ])
    expect(patchBody(changes)).toEqual({ motto: 'Weltraum', addressCity: null })
  })

  it('describes the changes one per line', () => {
    const text = describeChanges('Sola 2027', changesFor(camp(), { motto: 'X', street: 'Weg 1' }))
    expect(text).toBe('Camp: Sola 2027\n\nMotto: Piraten → X\nStreet: (empty) → Weg 1')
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
  const patches: { path: string; body: unknown }[] = []
  const fetchStub: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      patches.push({ path: url.pathname, body })
      return Response.json({ ...camp(), ...body })
    }
    if (url.pathname === '/api/camps/c1') return Response.json(camp())
    if (url.pathname === '/api/camps') {
      return Response.json(
        collection([camp(), camp({ id: 'c2', title: 'Pfila 2027', motto: null })]),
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
    const result = await client.callTool({ name: 'update_camp', arguments: args })
    return {
      isError: Boolean(result.isError),
      text: (result.content as { text: string }[])[0]!.text,
    }
  }
  return { call, patches, asked }
}

describe('update_camp', () => {
  it('without form support: previews the changes, then saves on confirm', async () => {
    const { call, patches } = await connect()
    const preview = await call({ camp: 'Sola 2027', motto: 'Weltraum', city: '' })
    expect(preview.text).toContain('Not changed yet.')
    expect(preview.text).toContain('Motto: Piraten → Weltraum')
    expect(preview.text).toContain('City: Bern → (empty)')
    expect(patches).toHaveLength(0)

    const done = await call({ camp: 'Sola 2027', motto: 'Weltraum', city: '', confirm: true })
    expect(done.text).toContain('Camp updated.')
    expect(patches).toEqual([
      { path: '/api/camps/c1', body: { motto: 'Weltraum', addressCity: null } },
    ])
    expect(done.text).not.toContain('notStored')
  })

  it('asks which camp in a form when the camp is missing, and confirms in a form', async () => {
    const { call, patches, asked } = await connect({
      ask: (_message, properties) =>
        properties.includes('camp')
          ? { action: 'accept', content: { camp: 'Pfila 2027' } }
          : { action: 'accept', content: { confirm: true } },
    })
    const done = await call({ title: 'Pfila 2028' })
    expect(done.text).toContain('Camp updated.')
    expect(asked.map((a) => a.properties)).toEqual([['camp'], ['confirm']])
    expect(patches).toHaveLength(1)
  })

  it('asks the camp and the missing new value in one form', async () => {
    const { call, patches, asked } = await connect({
      ask: (_message, properties) =>
        properties.includes('camp')
          ? { action: 'accept', content: { camp: 'Sola 2027', motto: 'Weltraum' } }
          : { action: 'accept', content: { confirm: true } },
    })
    const done = await call({ askFor: ['motto'] })
    expect(done.text).toContain('Camp updated.')
    expect(asked.map((a) => a.properties)).toEqual([['camp', 'motto'], ['confirm']])
    expect(asked[1]?.message).toContain('Motto: Piraten → Weltraum')
    expect(patches).toEqual([{ path: '/api/camps/c1', body: { motto: 'Weltraum' } }])
  })

  it('asks only the new value when the camp is known, and in the chat without forms', async () => {
    const withForm = await connect({
      ask: (_message, properties) =>
        properties.includes('motto')
          ? { action: 'accept', content: { motto: 'Weltraum' } }
          : { action: 'decline' },
    })
    await withForm.call({ camp: 'Sola 2027', askFor: ['motto'] })
    expect(withForm.asked[0]?.properties).toEqual(['motto'])

    const { call, patches } = await connect()
    const chat = await call({ askFor: ['motto', 'city'] })
    expect(chat.text).toContain('Ask the user for: which camp: "Sola 2027"')
    expect(chat.text).toContain('the new motto (at most 128 characters); the new city')
    expect(patches).toHaveLength(0)
  })

  it('does not ask what to change, and does not write when the form is declined', async () => {
    const { call, patches, asked } = await connect({ ask: () => ({ action: 'decline' }) })
    const none = await call({ camp: 'Sola 2027' })
    expect(none.text).toContain('Nothing to change was given.')
    expect(asked).toHaveLength(0)

    const declined = await call({ camp: 'Sola 2027', motto: 'X', confirm: true })
    expect(declined.text).toBe('Cancelled. Nothing was changed.')
    expect(patches).toHaveLength(0)
  })

  it('does nothing when the values are already set, and rejects too long values', async () => {
    const { call, patches } = await connect()
    expect((await call({ camp: 'Sola 2027', motto: 'Piraten' })).text).toContain(
      'already has these values',
    )
    const long = await call({ camp: 'Sola 2027', title: 'x'.repeat(40) })
    expect(long.isError).toBe(true)
    expect(patches).toHaveLength(0)
  })

  it('notes a title that another camp already has, and respects ECAMP_ALLOWED_CAMPS', async () => {
    const { call } = await connect()
    const note = await call({ camp: 'Sola 2027', title: 'Pfila 2027' })
    expect(note.text).toContain('Note: you already have a camp with this title.')

    const blocked = await connect({ allowedCamps: 'other' })
    const result = await blocked.call({ camp: 'Sola 2027', motto: 'X', confirm: true })
    expect(result.isError).toBe(true)
    expect(blocked.patches).toHaveLength(0)
  })
})
