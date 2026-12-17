import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Config } from '../config.js'
import { ask, type Answers, type Question } from './ask.js'
import type { CampInfo } from './camps.js'
import { campLabel, resolveCamp } from './resolve.js'
import { textResult } from './result.js'

/** A detail that may be missing: the form question, and how to ask for it in the chat. */
export interface Need {
  question: Question
  need: string
}

export interface Words {
  /** Result when the user cancels, e.g. `Cancelled. Nothing was added.` */
  cancelled: string
  /** Start of the result when nothing was written yet, e.g. `Not added yet.` */
  notYet: string
}

/**
 * Ask for the missing details in one form. Without form support the result says what to ask in
 * the chat. Returns the answers, or a result that ends the tool call.
 */
export async function fillIn(
  server: McpServer,
  message: string,
  needs: Record<string, Need>,
  words: Words,
): Promise<{ answers: Answers } | { stop: CallToolResult }> {
  const keys = Object.keys(needs)
  if (keys.length === 0) return { answers: {} }
  const questions = Object.fromEntries(keys.map((k) => [k, needs[k]!.question]))
  const reply = await ask(server, message, questions, keys)
  if (reply && !reply.accepted) return { stop: textResult(words.cancelled) }
  if (!reply) {
    return {
      stop: textResult(
        `${words.notYet} Ask the user for: ${keys.map((k) => needs[k]!.need).join('; ')}. Then repeat the request with all details.`,
      ),
    }
  }
  return { answers: reply.answers }
}

/** A choice from a list as a need: the form shows the options, the chat lists them. */
export const choice = (title: string, options: readonly string[], what: string): Need => ({
  question: { type: 'string', title, enum: [...options] },
  need: `${what}: ${options.map((o) => JSON.stringify(o)).join(', ')}`,
})

/** The camp as a need, and how to read the answer. */
export const campNeed = (camps: readonly CampInfo[]): Need =>
  choice('Camp', camps.map(campLabel), 'which camp')

export const pickedCamp = (answer: unknown, camps: readonly CampInfo[]): CampInfo | undefined =>
  typeof answer === 'string' ? resolveCamp(answer, camps) : undefined

/** Whether a write needs the user's yes first: always when `always`, else only if configured. */
export const needsConfirmation = (config: Config, always = false): boolean =>
  always || config.confirmWrites

/**
 * Ask for the final yes with the summary. Returns `undefined` when the user agreed (by the form,
 * or by `confirm` when forms are not supported) or when no confirmation is needed (see
 * `needsConfirmation`), otherwise the result that ends the tool call.
 * `always` is for changes that must be confirmed whatever the setting (deletes, invitations).
 */
export async function confirmWrite(
  server: McpServer,
  config: Config,
  summary: string,
  button: string,
  confirm: boolean | undefined,
  words: Words,
  always = false,
): Promise<CallToolResult | undefined> {
  if (!needsConfirmation(config, always)) return undefined
  const reply = await ask(server, summary, { confirm: { type: 'boolean', title: button } })
  if (reply) {
    return !reply.accepted || reply.answers.confirm !== true
      ? textResult(words.cancelled)
      : undefined
  }
  return confirm === true
    ? undefined
    : textResult(
        `${words.notYet}\n${summary}\nShow this to the user. If they agree, repeat the request with confirm set to true.`,
      )
}

/** Trimmed text, or `undefined` for anything empty or not text. */
export const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

export const normalize = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ')
