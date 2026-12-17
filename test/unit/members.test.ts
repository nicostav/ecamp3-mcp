import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { parseConfig } from '../../src/config.js'
import { createServer } from '../../src/server.js'
import { isEmail, memberEntries, resolveMember, toRole } from '../../src/tools/members.js'

const anna = {
  id: 'm1',
  name: 'Anna Muster',
  email: 'anna@example.com',
  role: 'member',
  status: 'established',
}
const ben = { id: 'm2', name: 'Ben Beispiel', role: 'guest', status: 'established' }

describe('member helpers', () => {
  it('maps roles in the user words to eCamp roles', () => {
    expect(toRole('Administrator')).toBe('manager')
    expect(toRole('member')).toBe('member')
    expect(toRole('boss')).toBeUndefined()
  })

  it('validates e-mail addresses', () => {
    expect(isEmail('a@b.ch')).toBe(true)
    expect(isEmail('a@b')).toBe(false)
  })

  it('finds a member by name, e-mail or part of it', () => {
    expect(resolveMember('anna muster', [anna, ben])).toBe(anna)
    expect(resolveMember('ANNA@example.com', [anna, ben])).toBe(anna)
    expect(resolveMember('beispiel', [anna, ben])).toBe(ben)
    expect(() => resolveMember('e', [anna, ben])).toThrow(/several members/)
    expect(() => resolveMember('zed', [anna, ben])).toThrow(/No member matches/)
  })

  it('lists established and invited members, not inactive ones', () => {
    const list = memberEntries([
      { id: 'a', status: 'invited', role: 'manager', inviteEmail: 'x@y.ch' },
      { id: 'b', status: 'inactive', role: 'guest', inviteEmail: null },
    ] as never)
    expect(list).toEqual([
      { id: 'a', name: 'x@y.ch', email: 'x@y.ch', role: 'administrator', status: 'invited' },
    ])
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
      return Response.json({ id: 'new', status: 'invited', ...body })
    }
    if (url.pathname === '/api/camps') {
      return Response.json(
        collection([{ id: 'c1', title: 'Sola 2027', isPrototype: false, _links: {} }]),
      )
    }
    if (url.pathname === '/api/camp_collaborations') {
      return Response.json(
        collection([
          {
            id: 'm1',
            status: 'established',
            role: 'member',
            inviteEmail: null,
            _links: { user: { href: '/api/users/u2' } },
            _embedded: { user: { displayName: 'Anna Muster' } },
          },
        ]),
      )
    }
    if (url.pathname === '/api/profiles') {
      return Response.json(
        collection([{ email: 'anna@example.com', _links: { user: { href: '/api/users/u2' } } }]),
      )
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

describe('invite_member', () => {
  it('previews, then sends the invitation on confirm', async () => {
    const { call, writes } = await connect()
    const args = { camp: 'Sola 2027', email: 'new@example.com', role: 'administrator' }
    const preview = await call('invite_member', args)
    expect(preview.text).toContain('Role: administrator')
    expect(writes).toHaveLength(0)
    const done = await call('invite_member', { ...args, confirm: true })
    expect(done.text).toContain('Invitation sent.')
    expect(writes[0]).toMatchObject({
      method: 'POST',
      path: '/api/camp_collaborations',
      body: { camp: '/api/camps/c1', inviteEmail: 'new@example.com', role: 'manager' },
    })
  })

  it('still asks for confirmation when confirmation is off', async () => {
    const { call, writes } = await connect(false)
    const preview = await call('invite_member', {
      camp: 'Sola 2027',
      email: 'new@example.com',
      role: 'guest',
    })
    expect(preview.text).toContain('Not invited yet.')
    expect(writes).toHaveLength(0)
  })

  it('asks for missing details, refuses bad input and people already in', async () => {
    const { call, writes } = await connect()
    expect((await call('invite_member', { camp: 'Sola 2027' })).text).toContain(
      'Ask the user for: the e-mail address of the person; the role',
    )
    expect((await call('invite_member', { email: 'nope', role: 'guest' })).isError).toBe(true)
    const known = await call('invite_member', {
      camp: 'Sola 2027',
      email: 'anna@example.com',
      role: 'guest',
      confirm: true,
    })
    expect(known.isError).toBe(true)
    expect(writes).toHaveLength(0)
  })
})

describe('update_member_role', () => {
  it('shows the change, then sends only the role', async () => {
    const { call, writes } = await connect()
    const args = { camp: 'Sola 2027', member: 'anna', role: 'administrator' }
    expect((await call('update_member_role', args)).text).toContain('Role: member → administrator')
    await call('update_member_role', { ...args, confirm: true })
    expect(writes).toEqual([
      { method: 'PATCH', path: '/api/camp_collaborations/m1', body: { role: 'manager' } },
    ])
  })

  it('asks for the person and role, and reports an unchanged role', async () => {
    const { call, writes } = await connect()
    expect((await call('update_member_role', { camp: 'Sola 2027' })).text).toContain(
      'Ask the user for: which person',
    )
    const same = await call('update_member_role', {
      camp: 'Sola 2027',
      member: 'Anna Muster',
      role: 'member',
    })
    expect(same.text).toContain('already has the role member')
    expect(writes).toHaveLength(0)
  })
})
