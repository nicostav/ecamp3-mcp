import { describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { parseConfig } from '../../src/config.js'
import { createServer } from '../../src/server.js'

// Read-only check of the MCP tools against a local eCamp instance with fixture data.
const config = parseConfig({
  ECAMP_API_URL: process.env.ECAMP_API_URL ?? 'http://localhost:3000/api',
  ECAMP_EMAIL: process.env.ECAMP_EMAIL ?? 'test@example.com',
  ECAMP_PASSWORD: process.env.ECAMP_PASSWORD ?? 'test',
  ECAMP_COOKIE_PREFIX: process.env.ECAMP_COOKIE_PREFIX ?? 'localhost_',
})

describe('MCP server (live)', () => {
  it('list_camps returns the fixture camps with periods and roles', async () => {
    const server = createServer(config)
    const client = new Client({ name: 'integration', version: '0.0.0' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(a), client.connect(b)])

    const result = await client.callTool({ name: 'list_camps', arguments: {} })
    await client.close()

    const content = (result as { content: { text: string }[] }).content
    expect(result.isError).toBeFalsy()
    const json = JSON.parse(/```json\n([\s\S]*)\n```$/.exec(content[0]!.text)![1]!)
    expect(json.length).toBeGreaterThan(0)
    expect(json[0]).toMatchObject({ id: expect.any(String), title: expect.any(String) })
    expect(json.some((c: { role: string | null }) => c.role !== null)).toBe(true)
    expect(json.some((c: { periods: unknown[] }) => c.periods.length > 0)).toBe(true)
  })
})
