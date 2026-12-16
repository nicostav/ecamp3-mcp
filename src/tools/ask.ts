import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

/** One question of a form shown to the user (MCP elicitation). */
export type Question =
  | { type: 'string'; title: string; description?: string; maxLength?: number; format?: 'date' }
  | { type: 'string'; title: string; description?: string; enum: string[] }
  | { type: 'boolean'; title: string; description?: string }

export type Answers = Record<string, string | number | boolean | string[]>

/** `undefined`: the user was not asked (no support, or asking failed). */
export type Reply = { accepted: true; answers: Answers } | { accepted: false } | undefined

/** Whether the connected client can show forms to the user (MCP elicitation). */
export function canAsk(server: McpServer): boolean {
  const elicitation = server.server.getClientCapabilities()?.elicitation
  return Boolean(elicitation) && (elicitation?.form !== undefined || elicitation?.url === undefined)
}

/**
 * Ask the user questions through a form, when the client supports it. Returns `undefined` when
 * it does not (or the request fails), so callers fall back to asking in the chat.
 */
export async function ask(
  server: McpServer,
  message: string,
  questions: Record<string, Question>,
  required: readonly string[] = [],
): Promise<Reply> {
  if (!canAsk(server)) return undefined
  try {
    const result = await server.server.elicitInput({
      mode: 'form',
      message,
      requestedSchema: { type: 'object', properties: questions, required: [...required] },
    })
    return result.action === 'accept'
      ? { accepted: true, answers: (result.content ?? {}) as Answers }
      : { accepted: false }
  } catch (error) {
    console.error(`Asking the user failed: ${error instanceof Error ? error.message : 'unknown'}`)
    return undefined
  }
}
