import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ConfigError, parseConfig } from './config.js'
import { SERVER_NAME, SERVER_VERSION, createServer } from './server.js'

// stdout belongs to the MCP protocol: everything human-readable goes to stderr.
async function main(): Promise<void> {
  let config
  try {
    config = parseConfig(process.env)
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`${SERVER_NAME}: ${error.message}`)
      process.exit(1)
    }
    throw error
  }

  const server = createServer(config)
  await server.connect(new StdioServerTransport())
  console.error(
    `${SERVER_NAME} ${SERVER_VERSION} ready (${new URL(config.apiUrl).origin}, ` +
      `${config.readOnly ? 'read-only' : 'read-write'})`,
  )
}

main().catch((error: unknown) => {
  console.error(`${SERVER_NAME}: fatal: ${error instanceof Error ? error.message : 'unknown'}`)
  process.exit(1)
})
