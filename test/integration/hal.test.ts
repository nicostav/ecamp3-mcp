import { describe, expect, it } from 'vitest'
import { parseConfig } from '../../src/config.js'
import { EcampClient } from '../../src/client/http.js'
import { HalClient, embeddedMany, iriId, linkHref } from '../../src/client/hal.js'
import type { Activity, Camp, ScheduleEntry } from '../../src/client/types.js'

// Read-only checks against a local eCamp instance with its fixture data (AGENTS.md §8).
const config = parseConfig({
  ECAMP_API_URL: process.env.ECAMP_API_URL ?? 'http://localhost:3000/api',
  ECAMP_EMAIL: process.env.ECAMP_EMAIL ?? 'test@example.com',
  ECAMP_PASSWORD: process.env.ECAMP_PASSWORD ?? 'test',
  ECAMP_COOKIE_PREFIX: process.env.ECAMP_COOKIE_PREFIX ?? 'localhost_',
})

describe('eCamp HAL (live)', () => {
  const client = new EcampClient(config)
  const hal = new HalClient(client, config.apiUrl)

  it('lists the camps of the logged-in user', async () => {
    const me = await client.currentUserIri()
    const { items, totalItems } = await hal.getCollection<Camp>('/camps', { campCollaborator: me })

    expect(items.length).toBeGreaterThan(0)
    expect(totalItems).toBe(items.length)
    for (const camp of items) {
      expect(typeof camp.title).toBe('string')
      expect(iriId(linkHref(camp, 'self') ?? '')).toBe(camp.id)
    }
  })

  it('reads activities with embedded schedule entries', async () => {
    const me = await client.currentUserIri()
    const camps = await hal.getCollection<Camp>('/camps', { campCollaborator: me })
    const camp = camps.items.find((c) => !c.isPrototype)!

    const { items } = await hal.getCollection<Activity>('/activities', {
      camp: hal.iris.toIri(`/camps/${camp.id}`),
    })

    expect(items.length).toBeGreaterThan(0)
    const entries = items.flatMap((a) => embeddedMany<ScheduleEntry>(a, 'scheduleEntries'))
    expect(entries.length).toBeGreaterThan(0)
    expect(entries[0]?.start).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })
})
