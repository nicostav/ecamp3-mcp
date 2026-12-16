import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { parseConfig } from '../../src/config.js'
import { htmlToMarkdown, markdownToHtml } from '../../src/render/html.js'
import { createServer } from '../../src/server.js'

// Read-only check of the MCP tools against a local eCamp instance with fixture data.
const config = parseConfig({
  ECAMP_API_URL: process.env.ECAMP_API_URL ?? 'http://localhost:3000/api',
  ECAMP_EMAIL: process.env.ECAMP_EMAIL ?? 'test@example.com',
  ECAMP_PASSWORD: process.env.ECAMP_PASSWORD ?? 'test',
  ECAMP_COOKIE_PREFIX: process.env.ECAMP_COOKIE_PREFIX ?? 'localhost_',
})

describe('MCP server (live)', () => {
  const client = new Client({ name: 'integration', version: '0.0.0' })

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  // A restarting API takes up to a minute to answer again.
  const waitForApi = async () => {
    const root = config.apiUrl.replace(/\/$/, '') + '/'
    for (let attempt = 0; attempt < 30; attempt++) {
      const ok = await fetch(root).then(
        (r) => r.ok,
        () => false,
      )
      if (ok) return
      await pause(3000)
    }
  }

  beforeAll(async () => {
    await waitForApi()
    const server = createServer(config)
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(a), client.connect(b)])
  })
  afterAll(() => client.close())

  // The local API now and then answers 502 while it is busy. Reads are retried; a confirmed
  // write is not, because it may have gone through.
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const retries = args.confirm === true ? 0 : 8
    for (let attempt = 0; ; attempt++) {
      const result = await client.callTool({ name, arguments: args })
      const out = (result as { content: { text: string }[] }).content[0]!.text
      if (result.isError && out.includes('not available right now') && attempt < retries) {
        await pause(5000 * (attempt + 1))
        continue
      }
      return { isError: Boolean(result.isError), out }
    }
  }
  const jsonOf = (out: string) => {
    const match = /```json\n([\s\S]*)\n```$/.exec(out)
    if (!match) throw new Error(`Tool result has no JSON block: ${out.slice(0, 200)}`)
    return JSON.parse(match[1]!)
  }

  it('list_camps returns the fixture camps with periods and roles, without IDs', async () => {
    const { isError, out } = await call('list_camps')
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(json.length).toBeGreaterThan(0)
    expect(json[0]).toMatchObject({ name: expect.any(String) })
    expect(json.some((c: { yourRole?: string }) => c.yourRole !== undefined)).toBe(true)
    expect(json.some((c: { periods: unknown[] }) => c.periods.length > 0)).toBe(true)
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('get_camp_members answers by camp name', async () => {
    const { isError, out } = await call('get_camp_members', { camp: 'Sola 2025' })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(json.camp).toMatch(/^Sola 2025/)
    expect(json.members.length).toBeGreaterThan(0)
    expect(json.members.map((m: { name: string }) => m.name)).toContain('Luke Skywalker')
    expect(JSON.stringify(json)).not.toContain('"id"')
    expect(json.members.find((m: { name: string }) => m.name === 'Luke Skywalker').email).toBe(
      'luke@skywalker.com',
    )
  })

  it('get_camp_members lists the candidates for an ambiguous or unknown name', async () => {
    const ambiguous = await call('get_camp_members', { camp: 'Pfila 2023' })
    expect(ambiguous.isError).toBe(true)
    expect(ambiguous.out).toMatch(/matches 2 camps|same name and start date/)

    const unknown = await call('get_camp_members', { camp: 'No such camp' })
    expect(unknown.isError).toBe(true)
    expect(unknown.out).toContain('Your camps:')
  })

  it('get_camp_overview summarizes the fixture camp', async () => {
    const { isError, out } = await call('get_camp_overview', { camp: 'Sola 2025' })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(json.title).toBe('Star Wars')
    expect(json.periods[0].days).toBeGreaterThan(0)
    expect(json.activities).toBeGreaterThan(0)
    expect(json.byCategory.length).toBeGreaterThan(0)
    expect(json.members).toBeGreaterThan(0)
    expect(json.daysWithoutResponsible).toBeGreaterThanOrEqual(0)
    expect(json.materialItems).toBeGreaterThanOrEqual(0)
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('list_activities filters by category and shows times and responsibles', async () => {
    const { isError, out } = await call('list_activities', { camp: 'Sola 2025', category: 'LS' })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(json.length).toBeGreaterThan(0)
    for (const a of json) expect(a.category).toMatch(/^LS /)
    expect(json[0].schedule[0].start).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(json.some((a: { responsible?: string[] }) => a.responsible?.length)).toBe(true)
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('get_activity returns the content of an activity as Markdown', async () => {
    const { isError, out } = await call('get_activity', {
      camp: 'Sola 2025',
      activity: 'Macht und Verantwortung',
    })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(json.title).toBe('Macht und Verantwortung')
    expect(json.content).toContain('Die Teilnehmer diskutieren')
    expect(json.contentNotShown).toBeUndefined()
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('program_stats sums the programme hours of a camp', async () => {
    const { isError, out } = await call('program_stats', { camp: 'Sola 2025' })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(json.camp).toContain('Sola 2025')
    expect(json.totalHours).toBeGreaterThan(0)
    expect(json.byCategory.length).toBeGreaterThan(0)
    expect(json.byDay.length).toBeGreaterThan(0)
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('responsibility_report lists people with their hours', async () => {
    const { isError, out } = await call('responsibility_report', { camp: 'Sola 2025' })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(Array.isArray(json.people)).toBe(true)
    expect(json.unassigned.activities).toBeGreaterThanOrEqual(0)
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('find_incomplete_activities checks responsibles, time slots and content', async () => {
    const { isError, out } = await call('find_incomplete_activities', { camp: 'Sola 2025' })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(json.checked).toBe(18)
    expect(Array.isArray(json.incomplete)).toBe(true)
    // "Macht und Verantwortung" has text content, so it must not be flagged for it.
    const flagged = json.incomplete.find(
      (i: { title: string }) => i.title === 'Macht und Verantwortung',
    )
    expect(flagged?.missing ?? []).not.toContain('no content')
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('material_summary adds up the material of a camp', async () => {
    const { isError, out } = await call('material_summary', { camp: 'Basiskurs Wolfsstufe 2025' })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(json.entries).toBeGreaterThan(0)
    expect(json.rows.length).toBeGreaterThan(0)
    expect(JSON.stringify(json)).not.toContain('"id"')
    const filtered = await call('material_summary', {
      camp: 'Basiskurs Wolfsstufe 2025',
      list: 'Coop',
    })
    expect(jsonOf(filtered.out).entries).toBeLessThan(json.entries)
    const unknown = await call('material_summary', {
      camp: 'Basiskurs Wolfsstufe 2025',
      list: 'Nope',
    })
    expect(unknown.isError).toBe(true)
    expect(unknown.out).toContain('Coop')
  })

  it('get_schedule returns the programme per day in time order', async () => {
    const { isError, out } = await call('get_schedule', { camp: 'Sola 2025' })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(json.days.length).toBeGreaterThan(0)
    for (const day of json.days) {
      const starts = day.slots.map((s: { start: string }) => s.start)
      expect(starts).toEqual([...starts].sort())
    }
    const one = jsonOf(
      (await call('get_schedule', { camp: 'Sola 2025', date: json.days[0].date })).out,
    )
    expect(one.days).toHaveLength(1)
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('find_conflicts reports scheduling problems of a camp', async () => {
    const { isError, out } = await call('find_conflicts', { camp: 'Sola 2025' })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(typeof json.conflicts).toBe('number')
    expect(Array.isArray(json.list)).toBe(true)
    const outside = jsonOf(
      (await call('find_conflicts', { camp: 'Sola 2025', checks: ['outside period'] })).out,
    )
    expect(outside.list.every((c: { type: string }) => c.type === 'outside period')).toBe(true)
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('get_day_responsibles lists the people responsible per day', async () => {
    const { isError, out } = await call('get_day_responsibles', {
      camp: 'Basiskurs Wolfsstufe 2025',
    })
    expect(isError).toBe(false)
    const json = jsonOf(out)
    expect(json.days).toHaveLength(8)
    expect(json.days.some((d: { responsible: string[] }) => d.responsible.length > 0)).toBe(true)
    const one = jsonOf(
      (
        await call('get_day_responsibles', {
          camp: 'Basiskurs Wolfsstufe 2025',
          date: json.days[0].date,
        })
      ).out,
    )
    expect(one.days).toHaveLength(1)
    expect(JSON.stringify(json)).not.toContain('"id"')
  })

  it('search_activities finds content across camps', async () => {
    const inCamp = await call('search_activities', {
      query: 'Teilnehmer diskutieren',
      camp: 'Sola 2025',
    })
    expect(inCamp.isError).toBe(false)
    expect(jsonOf(inCamp.out).map((h: { title: string }) => h.title)).toContain(
      'Macht und Verantwortung',
    )
    const everywhere = await call('search_activities', { query: 'Pizza' })
    expect(everywhere.isError).toBe(false)
    const hits = jsonOf(everywhere.out)
    expect(hits.some((h: { title: string }) => h.title === 'SpoBlo')).toBe(true)
    expect(JSON.stringify(hits)).not.toContain('"id"')
    const none = await call('search_activities', { query: 'zzzqqq' })
    expect(none.out).toContain('No matching activities')
  }, 60_000)

  it('get_checklist_coverage and checklist content in get_activity', async () => {
    const r = await call('get_checklist_coverage', { camp: 'Basiskurs Wolfsstufe 2025' })
    expect(r.isError).toBe(false)
    expect(r.out).toContain('Ausbildungsziele')
    expect(r.out).not.toContain('"id"')
  }, 60_000)

  it('markdownToHtml keeps the real content of the fixture activities stable', async () => {
    const list = jsonOf((await call('list_activities', { camp: 'Sola 2025' })).out)
    let checked = 0
    for (const a of list.slice(0, 8) as { title: string; start?: string }[]) {
      const { out } = await call('get_activity', {
        camp: 'Sola 2025',
        activity: a.start ? `${a.title} (${a.start})` : a.title,
      })
      const content = String(jsonOf(out).content ?? '')
      if (!content) continue
      expect(htmlToMarkdown(markdownToHtml(content))).toBe(content)
      checked++
    }
    expect(checked).toBeGreaterThan(0)
  }, 60_000)

  describe('create_camp', () => {
    // The server has no delete tool, so the test camps are removed through the API directly.
    const removeTestCamps = async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await removeTestCampsOnce()
        } catch (error) {
          if (attempt >= 5) throw error
          await pause(5000 * attempt)
        }
      }
    }
    const removeTestCampsOnce = async () => {
      const api = config.apiUrl.replace(/\/$/, '')
      const login = await fetch(`${api}/authentication_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: process.env.ECAMP_EMAIL ?? 'test@example.com',
          password: process.env.ECAMP_PASSWORD ?? 'test',
        }),
      })
      const cookie = login.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ')
      // The API only lists camps with a filter; the user is in the payload of the `jwt_hp` cookie.
      const payload = /jwt_hp=[^.]*\.([^.;]+)/.exec(cookie)?.[1]
      if (!payload) throw new Error(`Login failed with ${login.status}`)
      const user = (JSON.parse(Buffer.from(payload, 'base64url').toString()) as { user: string })
        .user
      const list = await fetch(`${api}/camps?campCollaborator=${encodeURIComponent(user)}`, {
        headers: { Cookie: cookie },
      })
      if (!list.ok) throw new Error(`Listing camps failed with ${list.status}`)
      const camps = (
        (await list.json()) as { _embedded?: { items: { id: string; title: string }[] } }
      )._embedded?.items
      for (const camp of camps ?? []) {
        if (camp.title.startsWith('mcp-test-')) {
          const gone = await fetch(`${api}/camps/${camp.id}`, {
            method: 'DELETE',
            headers: { Cookie: cookie },
          })
          if (!gone.ok && gone.status !== 404) {
            throw new Error(`Removing ${camp.title} failed with ${gone.status}`)
          }
        }
      }
    }
    beforeAll(async () => {
      await waitForApi()
      await removeTestCamps()
    }, 180_000)
    afterAll(removeTestCamps)

    it('creates a camp from a template after confirmation', async () => {
      const args = {
        title: 'mcp-test-camp',
        start: '2031-07-12',
        end: '2031-07-19',
        template: 'J+S Kurs',
        periodName: 'Hauptlager',
      }
      const preview = await call('create_camp', args)
      expect(preview.out).toContain('Not created yet.')
      expect((await call('list_camps')).out).not.toContain('mcp-test-camp')

      const created = await call('create_camp', { ...args, confirm: true })
      expect(created.isError).toBe(false)
      const json = jsonOf(created.out)
      expect(json.period).toMatchObject({ start: '2031-07-12', end: '2031-07-19', days: 8 })
      expect(json.categories.length).toBeGreaterThan(0)
      expect(JSON.stringify(json)).not.toContain('"id"')

      const overview = await call('get_camp_overview', { camp: 'mcp-test-camp' })
      expect(jsonOf(overview.out).periods[0]).toMatchObject({ days: 8 })
    }, 60_000)

    it('update_camp changes and clears details after confirmation', async () => {
      const args = { camp: 'mcp-test-camp', motto: 'Weltraum', city: 'Bern' }
      const preview = await call('update_camp', args)
      expect(preview.out).toContain('Motto: (empty) → Weltraum')
      expect((await call('list_camps')).out).not.toContain('Weltraum')

      const done = await call('update_camp', { ...args, confirm: true })
      expect(done.isError).toBe(false)
      expect(jsonOf(done.out).changed).toHaveLength(2)
      expect(jsonOf(done.out)).not.toHaveProperty('notStored')

      const cleared = await call('update_camp', { camp: 'mcp-test-camp', motto: '', confirm: true })
      expect(jsonOf(cleared.out).changed[0]).toMatchObject({ from: 'Weltraum', to: null })
    }, 60_000)

    it('add_period adds a second period and refuses an overlapping one', async () => {
      const args = {
        camp: 'mcp-test-camp',
        periodName: 'Nachlager',
        start: '2031-08-20',
        end: '2031-08-22',
      }
      const overlap = await call('add_period', { ...args, start: '2031-07-15', confirm: true })
      expect(overlap.isError).toBe(true)
      expect(overlap.out).toContain('overlap')

      expect((await call('add_period', args)).out).toContain('Not added yet.')
      const added = await call('add_period', { ...args, confirm: true })
      expect(added.isError).toBe(false)
      expect(jsonOf(added.out)).toMatchObject({
        period: { description: 'Nachlager', start: '2031-08-20', end: '2031-08-22', days: 3 },
        periodsInCamp: 2,
      })
      const overview = await call('get_camp_overview', { camp: 'mcp-test-camp' })
      expect(jsonOf(overview.out).periods).toHaveLength(2)
    }, 60_000)

    it('update_period renames and shifts a period, and refuses an overlap', async () => {
      const args = { camp: 'mcp-test-camp', period: 'Nachlager', periodName: 'Ausklang' }
      const overlap = await call('update_period', { ...args, start: '2031-07-15', confirm: true })
      expect(overlap.isError).toBe(true)
      expect(overlap.out).toContain('overlap')

      expect((await call('update_period', { ...args, end: '2031-08-23' })).out).toContain(
        'Not changed yet.',
      )
      const done = await call('update_period', { ...args, end: '2031-08-23', confirm: true })
      expect(done.isError).toBe(false)
      expect(jsonOf(done.out).period).toMatchObject({
        description: 'Ausklang',
        start: '2031-08-20',
        end: '2031-08-23',
        days: 4,
      })
    }, 60_000)

    it('update_period asks about scheduled activities of a fixture camp, without changing it', async () => {
      const list = jsonOf((await call('list_camps')).out) as { name: string }[]
      const sola = list.find((c) => c.name.startsWith('Sola 2025'))
      expect(sola).toBeDefined()
      const overview = jsonOf((await call('get_camp_overview', { camp: sola!.name })).out)
      const first = overview.periods[0] as { start: string; end: string }
      const shift = (day: string): string =>
        new Date(Date.parse(day) + 7 * 86_400_000).toISOString().slice(0, 10)
      const result = await call('update_period', {
        camp: sola!.name,
        start: shift(first.start),
        end: shift(first.end),
      })
      expect(result.isError, result.out).toBe(false)
      expect(result.out).toMatch(/activities are scheduled|already|overlap|Not changed yet|outside/)
    }, 60_000)

    it('add_category and update_category create and change a category', async () => {
      const base = { camp: 'mcp-test-camp' }
      const add = await call('add_category', {
        ...base,
        name: 'Testkategorie',
        short: 'TK',
        color: 'purple',
        confirm: true,
      })
      expect(add.isError).toBe(false)
      expect(jsonOf(add.out).category).toMatchObject({ short: 'TK', color: 'Purple' })
      const change = await call('update_category', {
        ...base,
        category: 'TK',
        color: 'red',
        numbering: 'capital letters',
        confirm: true,
      })
      expect(change.isError).toBe(false)
      expect(jsonOf(change.out).category).toMatchObject({
        color: 'Red',
        numbering: 'capital letters',
      })
    }, 60_000)

    it('add_activity_state and update_activity_state add and rename a state', async () => {
      const base = { camp: 'mcp-test-camp' }
      const add = await call('add_activity_state', {
        ...base,
        stateName: 'Testzustand',
        confirm: true,
      })
      expect(add.isError, add.out).toBe(false)
      const rename = await call('update_activity_state', {
        ...base,
        state: 'Testzustand',
        newName: 'Umbenannt',
        confirm: true,
      })
      expect(rename.isError, rename.out).toBe(false)
      expect(jsonOf(rename.out).state).toBe('Umbenannt')
    }, 60_000)

    it('invite_member and update_member_role invite someone and change the role', async () => {
      const base = { camp: 'mcp-test-camp' }
      const invite = await call('invite_member', {
        ...base,
        email: 'mcp-test-invitee@example.com',
        role: 'guest',
        confirm: true,
      })
      expect(invite.isError, invite.out).toBe(false)
      const change = await call('update_member_role', {
        ...base,
        member: 'mcp-test-invitee@example.com',
        role: 'member',
        confirm: true,
      })
      expect(change.isError, change.out).toBe(false)
      expect(jsonOf(change.out).role).toBe('member')
    }, 60_000)

    it('create_activity, schedule_activity and update_activity work on a camp', async () => {
      const base = { camp: 'mcp-test-camp' }
      const created = await call('create_activity', {
        ...base,
        title: 'mcp-test-act',
        category: 'TK',
        start: '2031-07-12T09:30',
        end: '11:00',
        confirm: true,
      })
      expect(created.isError, created.out).toBe(false)
      const added = await call('schedule_activity', {
        ...base,
        activity: 'mcp-test-act',
        mode: 'add',
        start: '2031-07-13T09:00',
        end: '10:00',
        confirm: true,
      })
      expect(added.isError, added.out).toBe(false)
      const moved = await call('schedule_activity', {
        ...base,
        activity: 'mcp-test-act',
        mode: 'move',
        from: '2031-07-13T09:00',
        start: '2031-07-13T14:00',
        end: '15:00',
        confirm: true,
      })
      expect(moved.isError, moved.out).toBe(false)
      const renamed = await call('update_activity', {
        ...base,
        activity: 'mcp-test-act',
        location: 'Wiese',
        confirm: true,
      })
      expect(renamed.isError, renamed.out).toBe(false)
    }, 90_000)

    it('get_current_user returns the logged-in user', async () => {
      const me = await call('get_current_user', {})
      expect(me.isError, me.out).toBe(false)
      expect(jsonOf(me.out).name).toBeTruthy()
    }, 60_000)

    it('assign_responsible makes a member responsible for an activity', async () => {
      const done = await call('assign_responsible', {
        camp: 'mcp-test-camp',
        activity: 'mcp-test-act',
        person: 'me',
        confirm: true,
      })
      expect(done.isError, done.out).toBe(false)
      expect(jsonOf(done.out).responsible).toHaveLength(1)
      const removed = await call('remove_responsible', {
        camp: 'mcp-test-camp',
        activity: 'mcp-test-act',
        person: 'me',
        confirm: true,
      })
      expect(removed.isError, removed.out).toBe(false)
      expect(jsonOf(removed.out).responsible).toHaveLength(0)
    }, 60_000)

    it('add_material_list, get_material_lists and update_material_list manage lists', async () => {
      const base = { camp: 'mcp-test-camp', name: 'Testliste' }
      const added = await call('add_material_list', { ...base, confirm: true })
      expect(added.isError, added.out).toBe(false)
      expect(jsonOf(added.out).lists).toContain('Testliste')
      const again = await call('add_material_list', { ...base, confirm: true })
      expect(again.isError).toBe(true)
      const shown = await call('get_material_lists', { camp: 'mcp-test-camp' })
      expect(jsonOf(shown.out).lists.map((l: { name: string }) => l.name)).toContain('Testliste')
      const renamed = await call('update_material_list', {
        camp: 'mcp-test-camp',
        list: 'Testliste',
        newName: 'Umbenannt',
        confirm: true,
      })
      expect(renamed.isError, renamed.out).toBe(false)
      expect(jsonOf(renamed.out).list).toBe('Umbenannt')
    }, 60_000)

    it('content tools add and change text, storyboard rows and material', async () => {
      const base = { camp: 'mcp-test-camp', activity: 'mcp-test-act' }
      const added = await call('add_text_section', {
        ...base,
        title: 'Ablauf',
        text: 'Erste **Zeile**\n\n- eins\n- zwei',
        confirm: true,
      })
      expect(added.isError, added.out).toBe(false)
      const changed = await call('update_text_section', {
        ...base,
        section: 'Ablauf',
        text: 'Noch ein Absatz',
        mode: 'append',
        confirm: true,
      })
      expect(changed.isError, changed.out).toBe(false)
      expect(jsonOf(changed.out).text).toContain('Noch ein Absatz')
      const board = await call('update_storyboard', {
        ...base,
        time: '09:00',
        program: 'Begrüssung',
        responsible: 'Anna',
        confirm: true,
      })
      expect(board.out).toContain('This activity has no storyboard.')

      // The test camp has no template, so the storyboard is created directly.
      const api = config.apiUrl
      const login = await fetch(`${api}/authentication_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'test@example.com', password: 'test' }),
      })
      const cookie = login.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ')
      const get = async (path: string) =>
        (await (await fetch(`${api}${path}`, { headers: { Cookie: cookie } })).json()) as {
          _embedded: {
            items: {
              title: string
              name: string
              _links: Record<string, { href: string }> & {
                self: { href: string }
                rootContentNode: { href: string }
              }
            }[]
          }
        }
      const payload = /jwt_hp=[^.]*\.([^.;]+)/.exec(cookie)?.[1] ?? ''
      const user = (JSON.parse(Buffer.from(payload, 'base64url').toString()) as { user: string })
        .user
      const camp = (
        await get(`/camps?campCollaborator=${encodeURIComponent(user)}`)
      )._embedded.items.find((c) => c.title === 'mcp-test-camp')!
      const activity = (
        await get(`/activities?camp=${encodeURIComponent(camp._links.self.href)}`)
      )._embedded.items.find((a) => a.title === 'mcp-test-act')!
      const type = (await get('/content_types'))._embedded.items.find(
        (t) => t.name === 'Storyboard',
      )!
      const made = await fetch(`${api}/content_node/storyboards`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parent: activity._links.rootContentNode.href,
          slot: '1',
          position: 9,
          contentType: type._links.self.href,
          data: {
            sections: {
              'c1c0a1a2-0000-4000-8000-000000000001': {
                column1: '',
                column2Html: '',
                column3: '',
                position: 0,
              },
            },
          },
        }),
      })
      expect(made.ok, await made.clone().text()).toBe(true)

      const row = await call('update_storyboard', {
        ...base,
        time: '09:00',
        program: 'Begrüssung',
        responsible: 'Anna',
        confirm: true,
      })
      expect(row.isError, row.out).toBe(false)
      const second = await call('update_storyboard', {
        ...base,
        program: 'Spiel',
        time: '10:00',
        confirm: true,
      })
      expect(jsonOf(row.out).storyboard).toHaveLength(1)
      expect(jsonOf(second.out).storyboard).toHaveLength(2)
      const edit = await call('update_storyboard', {
        ...base,
        action: 'change',
        row: 1,
        responsible: 'Ben',
        confirm: true,
      })
      expect(jsonOf(edit.out).storyboard[0]).toMatchObject({
        program: 'Begrüssung',
        responsible: 'Ben',
      })

      const material = await call('add_material_item', {
        ...base,
        article: 'Seil',
        quantity: 10,
        unit: 'm',
        list: 'Baumarkt',
        confirm: true,
      })
      expect(material.isError, material.out).toBe(false)
    }, 90_000)

    it('create_camp creates a preparation day as a second period', async () => {
      const created = await call('create_camp', {
        title: 'mcp-test-prep',
        start: '2031-04-01',
        end: '2031-04-10',
        template: 'none',
        morePeriods: [{ name: 'Vorbereitungstag', start: '28.03.2031' }],
        confirm: true,
      })
      expect(created.isError).toBe(false)
      expect(jsonOf(created.out).morePeriods).toEqual([
        { description: 'Vorbereitungstag', start: '2031-03-28', end: '2031-03-28', days: 1 },
      ])
      const overview = await call('get_camp_overview', { camp: 'mcp-test-prep' })
      expect(jsonOf(overview.out).periods.map((p: { days: number }) => p.days)).toEqual([1, 10])
    }, 60_000)
  })
})
