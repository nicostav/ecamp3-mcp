import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { parseConfig } from '../../src/config.js'
import { createServer } from '../../src/server.js'

const manifest = JSON.parse(readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8'))

describe('manifest.json', () => {
  it('lists exactly the tools the server registers', async () => {
    const config = parseConfig({
      ECAMP_API_URL: 'http://localhost:3000/api',
      ECAMP_JWT_HP: 'a',
      ECAMP_JWT_S: 'b',
    })
    const server = createServer(config)
    const client = new Client({ name: 'manifest', version: '0.0.0' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(a), client.connect(b)])
    const { tools } = await client.listTools()
    await client.close()
    expect(manifest.tools.map((t: { name: string }) => t.name).sort()).toEqual(
      tools.map((t) => t.name).sort(),
    )
  })

  it('passes every form field to the server through an ECAMP_ variable', () => {
    const env = Object.values(manifest.server.mcp_config.env).join(' ')
    for (const key of Object.keys(manifest.user_config)) {
      expect(env, key).toContain(`\${user_config.${key}}`)
    }
  })

  it('keeps the password out of plain text', () => {
    expect(manifest.user_config.password.sensitive).toBe(true)
  })
})
