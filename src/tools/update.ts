import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { Camp } from '../client/types.js'
import { ask, type Question } from './ask.js'
import { loadCamps } from './camps.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'

/** The camp details `update_camp` can change: tool input name, eCamp field, label, maximum length. */
const FIELDS = {
  title: { api: 'title', label: 'Title', max: 32 },
  shortTitle: { api: 'shortTitle', label: 'Short title', max: 32 },
  motto: { api: 'motto', label: 'Motto', max: 128 },
  location: { api: 'addressName', label: 'Location', max: 128 },
  street: { api: 'addressStreet', label: 'Street', max: 128 },
  zipcode: { api: 'addressZipcode', label: 'Zip code', max: 128 },
  city: { api: 'addressCity', label: 'City', max: 128 },
  organizer: { api: 'organizer', label: 'Organizer', max: 64 },
  kind: { api: 'kind', label: 'Kind of camp', max: 64 },
  coach: { api: 'coachName', label: 'Coach', max: 64 },
  courseNumber: { api: 'courseNumber', label: 'Course number', max: 64 },
  courseKind: { api: 'courseKind', label: 'Course kind', max: 64 },
  trainingAdvisor: { api: 'trainingAdvisorName', label: 'Training advisor', max: 64 },
} as const

export type FieldKey = keyof typeof FIELDS
/** New values by field. An empty string clears the field; a missing key leaves it alone. */
export type Edits = Partial<Record<FieldKey, string>>

export interface Change {
  key: FieldKey
  label: string
  before: string | null
  after: string | null
}

const keys = Object.keys(FIELDS) as FieldKey[]
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null

/** Pure: what is wrong with the new values. */
export function editProblems(edits: Edits): string[] {
  const found: string[] = []
  for (const key of keys) {
    const value = edits[key]?.trim()
    if (value === undefined) continue
    if (key === 'title' && !value) found.push('The title can not be empty.')
    if (value.length > FIELDS[key].max) {
      found.push(
        `The ${FIELDS[key].label.toLowerCase()} must have at most ${FIELDS[key].max} characters (it has ${value.length}).`,
      )
    }
  }
  return found
}

/** Pure: the fields whose new value differs from the current one. */
export function changesFor(current: Camp, edits: Edits): Change[] {
  const record = current as unknown as Record<string, unknown>
  return keys.flatMap((key) => {
    if (edits[key] === undefined) return []
    const before = text(record[FIELDS[key].api])
    const after = text(edits[key])
    return before === after ? [] : [{ key, label: FIELDS[key].label, before, after }]
  })
}

/** Pure: the request body for a PATCH. */
export const patchBody = (changes: readonly Change[]): Record<string, string | null> =>
  Object.fromEntries(changes.map((c) => [FIELDS[c.key].api, c.after]))

/** Pure: one line per change, `Motto: Piraten → Weltraum`. */
export function describeChanges(camp: string, changes: readonly Change[], note?: string): string {
  const show = (value: string | null): string => value ?? '(empty)'
  return [
    `Camp: ${camp}`,
    '',
    ...changes.map((c) => `${c.label}: ${show(c.before)} → ${show(c.after)}`),
    ...(note ? ['', note] : []),
  ].join('\n')
}

const detail = (what: string) =>
  z
    .string()
    .optional()
    .describe(
      `${what}. Leave out to keep it as it is; an empty string removes it, only when the user asked to remove it.`,
    )

export function registerUpdateTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'update_camp',
    {
      title: 'Update a camp',
      description:
        'Change details of an existing camp: title, short title, motto, address (location, ' +
        'street, zip code, city) and the course details (organizer, kind of camp, coach, ' +
        'course number, course kind, training advisor). Use it when the user wants to change ' +
        'a camp; do not use it to create one. Pass only the details the user wants to change, ' +
        'taken from what the user said. When the user names a detail but not its new value, ' +
        'list it in askFor instead of asking in the chat; the camp and the values are then ' +
        'asked in one form. Nothing is changed until the user has confirmed the ' +
        'changes shown.',
      inputSchema: {
        camp: z.string().optional().describe('Name or title of the camp, e.g. "Sola 2025"'),
        title: detail('New title, at most 32 characters'),
        shortTitle: detail('New short title, at most 32 characters'),
        motto: detail('New motto, e.g. "Piraten"'),
        location: detail('Name of the camp site, e.g. "Wiese hinter der alten Mühle"'),
        street: detail('Street and number of the camp site'),
        zipcode: detail('Zip code of the camp site'),
        city: detail('Town of the camp site'),
        organizer: detail('Organization that runs the camp, e.g. "Pfadi Luftig"'),
        kind: detail('Kind of camp, e.g. "Zeltlager"'),
        coach: detail('Name of the coach'),
        courseNumber: detail('Official course number'),
        courseKind: detail('Official name of the kind of course'),
        trainingAdvisor: detail('Name of the training advisor'),
        askFor: z
          .array(z.enum(keys as [FieldKey, ...FieldKey[]]))
          .optional()
          .describe(
            'Details the user wants to change but has not given a new value for, e.g. ["motto"]. ' +
              'The user is asked for them in a form, together with the camp when that is missing.',
          ),
        confirm: z
          .boolean()
          .optional()
          .describe('Set to true only after the user has agreed to the changes shown'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ camp: query, confirm, askFor, ...input }) =>
      runTool(ctx, async () => {
        const edits: Edits = Object.fromEntries(
          Object.entries(input).filter(([, v]) => typeof v === 'string'),
        )
        const wrong = editProblems(edits)
        if (wrong.length) return inputError(wrong.join(' '))

        const me = await ctx.client.currentUserIri()
        const camps = await loadCamps(ctx, me)
        if (camps.length === 0) return textResult('You have no camps to change.')

        const given = query?.trim()
        let camp = given ? resolveCamp(given, camps) : undefined

        // Missing camp or missing new values: one form for both, otherwise the chat.
        const wanted = (askFor ?? []).filter((key) => edits[key] === undefined)
        if (!camp || wanted.length) {
          const labels = camps.map(campLabel)
          const questions: Record<string, Question> = {
            ...(camp ? {} : { camp: { type: 'string', title: 'Camp', enum: labels } }),
            ...Object.fromEntries(
              wanted.map((key) => [
                key,
                { type: 'string', title: FIELDS[key].label, maxLength: FIELDS[key].max },
              ]),
            ),
          }
          const reply = await ask(
            server,
            camp ? campLabel(camp) : 'Which camp, and what should change?',
            questions,
            Object.keys(questions),
          )
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was changed.')
          if (reply?.accepted) {
            for (const key of wanted) {
              const value = text(reply.answers[key])
              if (value) edits[key] = value
            }
            const again = editProblems(edits)
            if (again.length) return inputError(again.join(' '))
            const picked = reply.answers.camp
            if (!camp && typeof picked === 'string') camp = resolveCamp(picked, camps)
          } else {
            const needs = [
              ...(camp ? [] : [`which camp: ${labels.map((l) => JSON.stringify(l)).join(', ')}`]),
              ...wanted.map(
                (key) =>
                  `the new ${FIELDS[key].label.toLowerCase()} (at most ${FIELDS[key].max} characters)`,
              ),
            ]
            return textResult(
              `Not changed yet. Ask the user for: ${needs.join('; ')}. Then repeat the request with all details.`,
            )
          }
        }
        if (!camp) return textResult('Cancelled. Nothing was changed.')

        if (Object.keys(edits).length === 0) {
          return textResult(
            'Nothing to change was given. Ask the user what they want to change about the camp.',
          )
        }

        const { body: current } = await ctx.client.get<Camp>(`/camps/${camp.id}`)
        const changes = changesFor(current, edits)
        if (changes.length === 0) {
          return textResult('The camp already has these values. Nothing was changed.')
        }

        const titleChange = changes.find((c) => c.key === 'title')
        const clash =
          titleChange?.after &&
          camps.some(
            (c) =>
              c.id !== camp.id && c.title.trim().toLowerCase() === titleChange.after?.toLowerCase(),
          )
        const summary = describeChanges(
          campLabel(camp),
          changes,
          clash ? 'Note: you already have a camp with this title.' : undefined,
        )

        const reply = await ask(server, summary, {
          confirm: { type: 'boolean', title: 'Save the changes' },
        })
        if (reply) {
          if (!reply.accepted || reply.answers.confirm !== true) {
            return textResult('Cancelled. Nothing was changed.')
          }
        } else if (confirm !== true) {
          return textResult(
            `Not changed yet.\n${summary}\nShow this to the user. If they agree, repeat the request with confirm set to true.`,
          )
        }

        const { body } = await ctx.client.patch<Camp>(`/camps/${camp.id}`, {
          body: patchBody(changes),
          camp: camp.id,
        })
        const stored = changesFor(body, edits)
        return dataResult('Camp updated.', {
          camp: campLabel({ ...camp, title: body.title, shortTitle: body.shortTitle }),
          changed: changes.map((c) => ({ field: c.label, from: c.before, to: c.after })),
          ...(stored.length ? { notStored: stored.map((c) => c.label) } : {}),
        })
      }),
  )
}
