import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { Config } from '../config.js'
import type { EcampClient } from '../client/http.js'
import type { HalClient } from '../client/hal.js'
import {
  ApiError,
  AuthError,
  BlockedError,
  LookupError,
  RequestLimitError,
  WriteBlockedError,
} from '../client/errors.js'

export interface ToolContext {
  config: Config
  client: EcampClient
  hal: HalClient
}

// Neutral on purpose: a long warning makes models talk about it. The code block marks it as data.
const UNTRUSTED_NOTE = 'Data from eCamp (user-provided content):'

export function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] }
}

/**
 * Result with data from eCamp, marked as untrusted and placed in a code block (AGENTS.md §7).
 * `summary` is trusted text written by this server.
 */
export function dataResult(summary: string, data: unknown): CallToolResult {
  const json = JSON.stringify(data, null, 2)
  return textResult(`${summary}\n\n${UNTRUSTED_NOTE}\n\n\`\`\`json\n${json}\n\`\`\``)
}

/**
 * What the model may tell the user when something fails: short, plain and free of technical
 * detail (no status codes, paths, setting names or talk about tools). The technical message goes
 * to the log for the operator. Lookup errors already are user-level and list the options.
 */
function userMessage(error: unknown): string {
  if (error instanceof LookupError) return error.message
  if (error instanceof AuthError) {
    return 'Signing in to eCamp failed. The login settings of this setup need to be checked.'
  }
  if (error instanceof WriteBlockedError) {
    return 'Changes are not allowed in this setup (read-only mode or a restricted list of camps).'
  }
  if (error instanceof RequestLimitError) {
    return 'This request was too large to answer in one go. Ask for a smaller part, for example one day or one category.'
  }
  if (error instanceof BlockedError) {
    return 'eCamp refused the connection before sign-in. The address may be protected against automated access, so this setup cannot reach it.'
  }
  if (error instanceof ApiError) {
    if (error.status === 422) {
      const list = error.violations
        .map((v) => (v.field ? `${v.field}: ${v.message}` : v.message))
        .join('; ')
      return `eCamp did not accept the input${list ? `: ${list}` : '.'}`
    }
    if (error.status === 403) {
      return 'You do not have permission for this in eCamp. Changing a camp needs at least the member role in it.'
    }
    if (error.status === 404) return 'That could not be found in eCamp.'
    if (error.status === 0 || error.status >= 500) {
      return 'eCamp is not available right now. Try again in a moment.'
    }
  }
  return 'eCamp could not answer this. Try again in a moment.'
}

/** Error result for the model; the technical message is only logged (stderr, never stdout). */
export function errorResult(error: unknown): CallToolResult {
  console.error(
    `Tool failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown'}`,
  )
  return { isError: true, content: [{ type: 'text', text: userMessage(error) }] }
}

/** The input is not usable: a short plain message so the model can correct it. */
export function inputError(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] }
}

/** Run a tool body: fresh request budget, errors turned into error results. */
export async function runTool(
  ctx: ToolContext,
  body: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  ctx.client.startOperation()
  try {
    return await body()
  } catch (error) {
    return errorResult(error)
  }
}
