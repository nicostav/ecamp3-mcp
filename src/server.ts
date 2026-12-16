import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Config } from './config.js'
import { HalClient } from './client/hal.js'
import { EcampClient, type ClientOptions } from './client/http.js'
import { registerAdminTools } from './tools/admin.js'
import { registerUpdateTools } from './tools/update.js'
import { registerActivityTools } from './tools/activities.js'
import { registerReportTools } from './tools/reports.js'
import { registerCampTools } from './tools/camps.js'
import type { ToolContext } from './tools/result.js'

export const SERVER_NAME = 'ecamp3-mcp'
export const SERVER_VERSION = '0.0.0'

/**
 * Build the MCP server with all tools registered. Transport-agnostic so tests can connect it
 * in memory. Write tools are only registered when `ECAMP_READ_ONLY` is off (the client enforces
 * the same rule independently).
 */
export function createServer(config: Config, clientOptions: ClientOptions = {}): McpServer {
  const client = new EcampClient(config, clientOptions)
  const ctx: ToolContext = { config, client, hal: new HalClient(client, config.apiUrl) }

  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION })
  registerCampTools(server, ctx)
  registerActivityTools(server, ctx)
  registerReportTools(server, ctx)
  if (!config.readOnly) {
    registerAdminTools(server, ctx)
    registerUpdateTools(server, ctx)
  }
  return server
}
