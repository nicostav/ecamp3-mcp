import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { parseConfig } from '../../src/config.js'
import { createServer } from '../../src/server.js'
import { resolveState, titleProblems } from '../../src/tools/states.js'

const planning = { id: 's1', title: 'In planning', position: 0 }
const ready = { id: 's2', title: 'Ready', position: 1 }

describe('state helpers', () => {
  it('finds a state by name or part of it', () => {
    expect(resolveState('ready', [planning, ready])).toBe(ready)
    expect(resolveState('plan', [planning, ready])).toBe(planning)
    expect(() => resolveState('x', [planning, ready])).toThrow(/No state matches/)
    expect(() => resolveState('a', [planning, ready])).toThrow(/several states/)
  })

  it('limits the name length', () => {
    expect(titleProblems('x'.repeat(33))).toHaveLength(1)
    expect(titleProblems('ok')).toEqual([])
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

async function connect(confirmWrites = true) {
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = []
  const fetchStub: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      writes.push({ method: init.method, path: url.pathname, body })
      return Response.json({ ...planning, ...body })
    }
    if (url.pathname === '/api/camps') {
      return Response.json(
        collection([{ id: 'c1', title: 'Sola 2027', isPrototype: false, _links: {} }]),
      )
    }
    if (url.pathname === '/api/activity_progress_labels') {
      return Response.json(collection([planning, ready]))
    }
    return Response.json(collection([]))
  }
  const config = parseConfig({
    ECAMP_API_URL: 'http://localhost:3000/api',
    ECAMP_CONFIRM_WRITES: String(confirmWrites),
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

describe('add_activity_state', () => {
  it('previews, then adds after the existing states on confirm', async () => {
    const { call, writes } = await connect()
    const args = { camp: 'Sola 2027', stateName: 'Checked' }
    const preview = await call('add_activity_state', args)
    expect(preview.text).toContain('Existing states: In planning, Ready')
    expect(writes).toHaveLength(0)
    const done = await call('add_activity_state', { ...args, confirm: true })
    expect(done.text).toContain('State added.')
    expect(writes[0]).toMatchObject({
      method: 'POST',
      path: '/api/activity_progress_labels',
      body: { camp: '/api/camps/c1', title: 'Checked', position: 2 },
    })
  })

  it('writes right away when confirmation is off', async () => {
    const { call, writes } = await connect(false)
    const done = await call('add_activity_state', { camp: 'Sola 2027', stateName: 'Checked' })
    expect(done.text).toContain('State added.')
    expect(writes).toHaveLength(1)
  })

  it('asks for the name in the chat and refuses a duplicate', async () => {
    const { call } = await connect()
    expect((await call('add_activity_state', { camp: 'Sola 2027' })).text).toContain(
      'Ask the user for: the name of the state',
    )
    const duplicate = await call('add_activity_state', { camp: 'Sola 2027', stateName: 'ready' })
    expect(duplicate.isError).toBe(true)
  })
})

describe('update_activity_state', () => {
  it('shows the rename, then sends only the title', async () => {
    const { call, writes } = await connect()
    const args = { camp: 'Sola 2027', state: 'Ready', newName: 'Done' }
    expect((await call('update_activity_state', args)).text).toContain('Name: Ready → Done')
    await call('update_activity_state', { ...args, confirm: true })
    expect(writes).toEqual([
      { method: 'PATCH', path: '/api/activity_progress_labels/s2', body: { title: 'Done' } },
    ])
  })

  it('asks for the state and the new name, and refuses unchanged or duplicate names', async () => {
    const { call, writes } = await connect()
    expect((await call('update_activity_state', { camp: 'Sola 2027' })).text).toContain(
      'Ask the user for: which state',
    )
    const same = await call('update_activity_state', {
      camp: 'Sola 2027',
      state: 'Ready',
      newName: 'Ready',
    })
    expect(same.text).toContain('already has this name')
    const clash = await call('update_activity_state', {
      camp: 'Sola 2027',
      state: 'Ready',
      newName: 'In planning',
      confirm: true,
    })
    expect(clash.isError).toBe(true)
    expect(writes).toHaveLength(0)
  })
})
