import { readFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Config } from './config.js'
import { HalClient } from './client/hal.js'
import { EcampClient, type ClientOptions } from './client/http.js'
import { registerAdminTools } from './tools/admin.js'
import { registerActivityWriteTools } from './tools/activity-write.js'
import { registerContentWriteTools } from './tools/content-write.js'
import { registerMaterialListTools } from './tools/material-lists.js'
import { registerResponsibleTools } from './tools/responsible.js'
import { registerMeTools } from './tools/me.js'
import { registerCategoryTools } from './tools/categories.js'
import { registerMemberTools } from './tools/members.js'
import { registerStateTools } from './tools/states.js'
import { registerPeriodUpdateTool } from './tools/period-update.js'
import { registerPeriodTools } from './tools/periods.js'
import { registerUpdateTools } from './tools/update.js'
import { registerActivityTools } from './tools/activities.js'
import { registerReportTools } from './tools/reports.js'
import { registerCampTools } from './tools/camps.js'
import type { ToolContext } from './tools/result.js'

export const SERVER_NAME = 'ecamp3-mcp'

/** Shown to the model once per session. The user sees results, not tool plumbing. */
export const INSTRUCTIONS =
  'Talk to the user about camps, periods and activities, never about tools or their names. ' +
  'When the user speaks of themselves ("me", "my tasks"), look up who they are; never ask them for their own name. ' +
  'Do not mention which tool you used or could use, and do not offer follow-up steps by ' +
  'naming tools. Offer further changes in plain words only when the user asks what else is possible.'
/** The version of package.json, which sits next to the compiled files in every layout. */
function readVersion(): string {
  try {
    const file = new URL('../package.json', import.meta.url)
    return (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}
export const SERVER_VERSION = readVersion()

/**
 * Build the MCP server with all tools registered. Transport-agnostic so tests can connect it
 * in memory. Write tools are only registered when `ECAMP_READ_ONLY` is off (the client enforces
 * the same rule independently).
 */
export function createServer(config: Config, clientOptions: ClientOptions = {}): McpServer {
  const client = new EcampClient(config, clientOptions)
  const ctx: ToolContext = { config, client, hal: new HalClient(client, config.apiUrl) }

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS },
  )
  registerCampTools(server, ctx)
  registerMeTools(server, ctx)
  registerActivityTools(server, ctx)
  registerReportTools(server, ctx)
  if (!config.readOnly) {
    registerAdminTools(server, ctx)
    registerUpdateTools(server, ctx)
    registerPeriodTools(server, ctx)
    registerPeriodUpdateTool(server, ctx)
    registerCategoryTools(server, ctx)
    registerStateTools(server, ctx)
    registerMemberTools(server, ctx)
    registerActivityWriteTools(server, ctx)
    registerResponsibleTools(server, ctx)
    registerContentWriteTools(server, ctx)
    registerMaterialListTools(server, ctx)
  }
  return server
}
