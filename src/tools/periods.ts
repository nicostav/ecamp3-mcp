import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { Period } from '../client/types.js'
import { daysBetween } from './activities.js'
import { euDate, isoDate, problems } from './admin.js'
import { ask, type Question } from './ask.js'
import { loadCamps, type CampInfo } from './camps.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'

export interface PeriodDraft {
  start?: string
  end?: string
  periodName?: string
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

/** Pure: the existing period that the new days overlap, if any (periods of a camp must not). */
export function overlapping(
  periods: CampInfo['periods'],
  start: string,
  end: string,
): CampInfo['periods'][number] | undefined {
  return periods.find((p) => start <= p.end && end >= p.start)
}

/** Pure: the summary shown for confirmation. */
export function describePeriod(
  camp: string,
  draft: Required<PeriodDraft>,
  existing: number,
): string {
  return [
    `Camp: ${camp}`,
    '',
    `Period: ${draft.periodName}`,
    `Dates: ${euDate(draft.start)} – ${euDate(draft.end)} (${daysBetween(draft.start, draft.end)} days)`,
    '',
    `The camp has ${existing} period${existing === 1 ? '' : 's'} so far.`,
  ].join('\n')
}

const DETAILS: Record<keyof PeriodDraft, { question: Question; need: string }> = {
  periodName: {
    question: { type: 'string', title: 'Name of the period', maxLength: 32 },
    need: 'the name of the period, e.g. "Hauptlager" (at most 32 characters)',
  },
  start: {
    question: { type: 'string', title: 'First day', description: 'e.g. 12.07.2027' },
    need: 'the first day of the period, e.g. 12.07.2027',
  },
  end: {
    question: { type: 'string', title: 'Last day', description: 'e.g. 19.07.2027' },
    need: 'the last day of the period, e.g. 19.07.2027',
  },
}
const ORDER = ['periodName', 'start', 'end'] as const

export function registerPeriodTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'add_period',
    {
      title: 'Add a period to a camp',
      description:
        'Add another period (a name with a first and last day) to an existing camp, for example ' +
        'a second week. Use it when the user wants more days in a camp; do not use it to ' +
        'create a camp or to change an existing period. Call it right away: it asks the user ' +
        'for the camp and for every detail that is missing, so do not ask in the chat ' +
        'beforehand. Pass only what the user has said. Periods of a camp must not overlap. ' +
        'Nothing is added until the user has confirmed the summary shown.',
      inputSchema: {
        camp: z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"'),
        periodName: z
          .string()
          .optional()
          .describe('Name of the period, at most 32 characters, e.g. "Nachlager"'),
        start: z.string().optional().describe('First day, e.g. "2027-08-20"'),
        end: z.string().optional().describe('Last day, inclusive, e.g. "2027-08-22"'),
        confirm: z
          .boolean()
          .optional()
          .describe('Set to true only after the user has agreed to the summary shown'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    ({ camp: query, confirm, ...input }) =>
      runTool(ctx, async () => {
        const draft: PeriodDraft = {}
        const take = (source: Record<string, unknown>): void => {
          for (const key of ORDER) {
            const value = text(source[key])
            if (value) draft[key] = key === 'periodName' ? value : isoDate(value)
          }
        }
        take(input)
        const wrong = problems(draft)
        if (wrong.length) return inputError(wrong.join(' '))

        const me = await ctx.client.currentUserIri()
        const camps = await loadCamps(ctx, me)
        if (camps.length === 0) return textResult('You have no camps to add a period to.')
        const labels = camps.map(campLabel)
        let camp = text(query) ? resolveCamp(text(query)!, camps) : undefined

        // Missing camp or details: one form for all of them, otherwise the chat.
        const missing = ORDER.filter((key) => !draft[key])
        if (!camp || missing.length) {
          const questions: Record<string, Question> = {
            ...(camp ? {} : { camp: { type: 'string', title: 'Camp', enum: labels } }),
            ...Object.fromEntries(missing.map((key) => [key, DETAILS[key].question])),
          }
          const reply = await ask(
            server,
            camp ? campLabel(camp) : 'Which camp, and which period?',
            questions,
            Object.keys(questions),
          )
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was added.')
          if (!reply) {
            const needs = [
              ...(camp ? [] : [`which camp: ${labels.map((l) => JSON.stringify(l)).join(', ')}`]),
              ...missing.map((key) => DETAILS[key].need),
            ]
            return textResult(
              `Not added yet. Ask the user for: ${needs.join('; ')}. Then repeat the request with all details.`,
            )
          }
          take(reply.answers)
          const again = problems(draft)
          if (again.length) return inputError(again.join(' '))
          const picked = reply.answers.camp
          if (!camp && typeof picked === 'string') camp = resolveCamp(picked, camps)
        }
        if (!camp || !draft.start || !draft.end || !draft.periodName) {
          return textResult('Not added: some details are still missing.')
        }
        const ready = draft as Required<PeriodDraft>

        const clash = overlapping(camp.periods, ready.start, ready.end)
        if (clash) {
          return inputError(
            `These days overlap the period ${JSON.stringify(clash.description ?? 'without a name')} ` +
              `(${euDate(clash.start)} – ${euDate(clash.end)}). Periods of a camp must not overlap.`,
          )
        }

        const summary = describePeriod(campLabel(camp), ready, camp.periods.length)
        const reply = await ask(server, summary, {
          confirm: { type: 'boolean', title: 'Add the period' },
        })
        if (reply) {
          if (!reply.accepted || reply.answers.confirm !== true) {
            return textResult('Cancelled. Nothing was added.')
          }
        } else if (confirm !== true) {
          return textResult(
            `Not added yet.\n${summary}\nShow this to the user. If they agree, repeat the request with confirm set to true.`,
          )
        }

        const { body } = await ctx.client.post<Period>('/periods', {
          body: {
            camp: ctx.hal.iris.toIri(`/camps/${camp.id}`),
            description: ready.periodName,
            start: ready.start,
            end: ready.end,
          },
          camp: camp.id,
        })
        return dataResult('Period added.', {
          camp: campLabel(camp),
          period: {
            ...(body.description ? { description: body.description } : {}),
            start: body.start,
            end: body.end,
            days: daysBetween(body.start, body.end),
          },
          periodsInCamp: camp.periods.length + 1,
        })
      }),
  )
}
