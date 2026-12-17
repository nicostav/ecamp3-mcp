import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { LookupError } from '../client/errors.js'
import type { Period, ScheduleEntry } from '../client/types.js'
import { daysBetween } from './activities.js'
import { euDate, isoDate, problems } from './admin.js'
import { ask, canAsk, type Question } from './ask.js'
import { needsConfirmation } from './flow.js'
import { loadCamps } from './camps.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'

const DAY = 86_400_000
const FIELDS = ['periodName', 'start', 'end'] as const
type Field = (typeof FIELDS)[number]

const normalize = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ')
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

/** How a period is named to the model: `Hauptlager (12.07.2027 – 19.07.2027)`. */
export const periodLabel = (p: Pick<Period, 'description' | 'start' | 'end'>): string =>
  `${p.description ?? 'Period'} (${euDate(p.start)} – ${euDate(p.end)})`

/** Pure: the period a user means, by its name or one of its days. */
export function resolvePeriod<T extends Pick<Period, 'description' | 'start' | 'end'>>(
  query: string,
  periods: readonly T[],
): T {
  const wanted = normalize(query)
  const day = isoDate(query)
  const list = periods.map((p) => JSON.stringify(periodLabel(p))).join(', ')
  const found = (matches: T[]): T | undefined => {
    if (matches.length > 1) {
      throw new LookupError(
        `${JSON.stringify(query)} matches several periods: ${list}. Ask which one is meant.`,
      )
    }
    return matches[0]
  }
  const hit =
    found(periods.filter((p) => normalize(p.description ?? '') === wanted)) ??
    found(periods.filter((p) => p.start === day || p.end === day)) ??
    found(periods.filter((p) => normalize(p.description ?? '').includes(wanted)))
  if (!hit) {
    throw new LookupError(`No period matches ${JSON.stringify(query)}. Periods: ${list}.`)
  }
  return hit
}

export interface PeriodEdits {
  periodName?: string
  start?: string
  end?: string
}

export interface PeriodChange {
  label: string
  before: string
  after: string
}

/** Pure: what differs between the period and the new values. */
export function periodChanges(period: Period, edits: PeriodEdits): PeriodChange[] {
  const changes: PeriodChange[] = []
  if (edits.periodName !== undefined && edits.periodName !== (period.description ?? '')) {
    changes.push({
      label: 'Name',
      before: period.description ?? '(empty)',
      after: edits.periodName,
    })
  }
  if (edits.start && edits.start !== period.start) {
    changes.push({ label: 'First day', before: euDate(period.start), after: euDate(edits.start) })
  }
  if (edits.end && edits.end !== period.end) {
    changes.push({ label: 'Last day', before: euDate(period.end), after: euDate(edits.end) })
  }
  return changes
}

/**
 * Pure: the number of scheduled activities that would end up outside the period after the
 * change. With `move`, they shift together with the start; otherwise they stay on their dates.
 */
export function entriesOutside(
  entries: readonly Pick<ScheduleEntry, 'start' | 'end'>[],
  period: Pick<Period, 'start' | 'end'>,
  next: { start: string; end: string },
  move: boolean,
): number {
  const shift = move ? Date.parse(next.start) - Date.parse(period.start) : 0
  const from = Date.parse(next.start)
  const to = Date.parse(next.end) + DAY
  return entries.filter((e) => Date.parse(e.start) + shift < from || Date.parse(e.end) + shift > to)
    .length
}

export function registerPeriodUpdateTool(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'update_period',
    {
      title: 'Change a period',
      description:
        'Change the name, first day or last day of an existing period of a camp, for example ' +
        'to shift a camp by a week. Use it when the user wants to change dates of a camp; do ' +
        'not use it to add a period or to change other camp details. Pass only what the user ' +
        'said. When the user names something to change but gives no new value, list it in ' +
        'askFor: the user is then asked in a form, together with the camp and period when ' +
        'those are missing. If activities are scheduled and the first day changes, the user ' +
        'decides whether they move along.',
      inputSchema: {
        camp: z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"'),
        period: z
          .string()
          .optional()
          .describe('Name of the period or one of its days, e.g. "Hauptlager" or "2027-07-12"'),
        periodName: z.string().optional().describe('New name, at most 32 characters'),
        start: z.string().optional().describe('New first day, e.g. "2027-07-19"'),
        end: z.string().optional().describe('New last day, inclusive, e.g. "2027-07-26"'),
        moveProgramme: z
          .boolean()
          .optional()
          .describe(
            'Only when the first day changes and activities are scheduled: true to move them ' +
              'along (same times relative to the start), false to keep them on their dates. ' +
              'Only when the user has said so.',
          ),
        askFor: z
          .array(z.enum(FIELDS))
          .optional()
          .describe(
            'Details the user wants to change but gave no new value for: periodName, start or end',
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
    ({ camp: campQuery, period: periodQuery, moveProgramme, askFor, confirm, ...input }) =>
      runTool(ctx, async () => {
        const edits: PeriodEdits = {}
        const take = (source: Record<string, unknown>): void => {
          for (const key of FIELDS) {
            const value = text(source[key])
            if (value) edits[key] = key === 'periodName' ? value : isoDate(value)
          }
        }
        take(input)
        const wrong = problems({ start: edits.start, end: edits.end, periodName: edits.periodName })
        if (wrong.length) return inputError(wrong.join(' '))

        const me = await ctx.client.currentUserIri()
        const camps = await loadCamps(ctx, me)
        if (camps.length === 0) return textResult('You have no camps to change.')
        const labels = camps.map(campLabel)
        let camp = text(campQuery) ? resolveCamp(text(campQuery)!, camps) : undefined

        // Missing camp or missing new values: one form for both, otherwise the chat.
        const wanted = (askFor ?? []).filter((key) => !edits[key])
        const titles: Record<Field, Question> = {
          periodName: { type: 'string', title: 'New name', maxLength: 32 },
          start: { type: 'string', title: 'New first day', description: 'e.g. 19.07.2027' },
          end: { type: 'string', title: 'New last day', description: 'e.g. 26.07.2027' },
        }
        if (!camp || wanted.length) {
          const questions: Record<string, Question> = {
            ...(camp ? {} : { camp: { type: 'string', title: 'Camp', enum: labels } }),
            ...Object.fromEntries(wanted.map((key) => [key, titles[key]])),
          }
          const reply = await ask(
            server,
            camp ? campLabel(camp) : 'Which camp, and what should change?',
            questions,
            Object.keys(questions),
          )
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was changed.')
          if (!reply) {
            const needs = [
              ...(camp ? [] : [`which camp: ${labels.map((l) => JSON.stringify(l)).join(', ')}`]),
              ...wanted.map(
                (key) =>
                  `the new ${key === 'periodName' ? 'name' : key === 'start' ? 'first day' : 'last day'}`,
              ),
            ]
            return textResult(
              `Not changed yet. Ask the user for: ${needs.join('; ')}. Then repeat the request with all details.`,
            )
          }
          take(reply.answers)
          const again = problems({
            start: edits.start,
            end: edits.end,
            periodName: edits.periodName,
          })
          if (again.length) return inputError(again.join(' '))
          const picked = reply.answers.camp
          if (!camp && typeof picked === 'string') camp = resolveCamp(picked, camps)
        }
        if (!camp) return textResult('Cancelled. Nothing was changed.')

        const campIri = ctx.hal.iris.toIri(`/camps/${camp.id}`)
        const { items: periods } = await ctx.hal.getCollection<Period>('/periods', {
          camp: campIri,
        })
        periods.sort((a, b) => a.start.localeCompare(b.start))

        // Which period: the only one, the one named, or ask.
        let period: Period | undefined = text(periodQuery)
          ? resolvePeriod(text(periodQuery)!, periods)
          : periods.length === 1
            ? periods[0]
            : undefined
        if (!period) {
          const options = periods.map(periodLabel)
          const reply = await ask(
            server,
            campLabel(camp),
            { period: { type: 'string', title: 'Period', enum: options } },
            ['period'],
          )
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was changed.')
          const picked = reply?.accepted ? reply.answers.period : undefined
          if (typeof picked !== 'string') {
            return textResult(
              `Not changed yet. Ask the user which period: ${options.map((o) => JSON.stringify(o)).join(', ')}.`,
            )
          }
          period = periods[options.indexOf(picked)]
        }
        if (!period) return textResult('Cancelled. Nothing was changed.')

        if (Object.keys(edits).length === 0) {
          return textResult(
            'Nothing to change was given. Ask the user what they want to change about the period.',
          )
        }
        const changes = periodChanges(period, edits)
        if (changes.length === 0) {
          return textResult('The period already has these values. Nothing was changed.')
        }
        const next = { start: edits.start ?? period.start, end: edits.end ?? period.end }
        if (next.end < next.start)
          return inputError('The end date must not be before the start date.')
        const clash = periods.find(
          (p) => p.id !== period.id && next.start <= p.end && next.end >= p.start,
        )
        if (clash) {
          return inputError(
            `These days overlap the period ${JSON.stringify(periodLabel(clash))}. Periods of a camp must not overlap.`,
          )
        }

        // Scheduled activities only matter when the first day changes or the period shrinks.
        const { items: entries } = await ctx.hal.getCollection<ScheduleEntry>('/schedule_entries', {
          period: ctx.hal.iris.toIri(`/periods/${period.id}`),
        })
        const startMoves = next.start !== period.start && entries.length > 0
        const fits = (moving: boolean): boolean =>
          entriesOutside(entries, period, next, moving) === 0
        const outside = (): ReturnType<typeof inputError> =>
          inputError(
            'Some scheduled activities would end up outside the new days. Choose days that ' +
              'contain them, or reschedule those activities first.',
          )
        let move = startMoves ? moveProgramme : false
        if (move === undefined && !fits(true) && !fits(false)) return outside()
        if (move !== undefined && !fits(move)) return outside()

        // The decision whether the programme moves is asked together with the confirmation.
        const decide = startMoves && move === undefined
        if (decide && !canAsk(server)) {
          return textResult(
            `Not changed yet. ${entries.length} activities are scheduled in this period and the first day changes. ` +
              'Ask the user whether they should move along (same times relative to the start) or stay on their dates. ' +
              'Then repeat the request with moveProgramme set to true or false.',
          )
        }
        const summary = [
          `Camp: ${campLabel(camp)}`,
          `Period: ${periodLabel(period)}`,
          '',
          ...changes.map((c) => `${c.label}: ${c.before} → ${c.after}`),
          ...(entries.length ? ['', `Scheduled activities in this period: ${entries.length}`] : []),
          ...(startMoves && move !== undefined
            ? [
                move
                  ? 'The activities move along with the first day.'
                  : 'The activities stay on their dates.',
              ]
            : []),
        ].join('\n')
        // Without confirmation only the question whether the programme moves is still asked.
        const confirming = needsConfirmation(ctx.config)
        const reply =
          confirming || decide
            ? await ask(server, confirming ? summary : campLabel(camp), {
                ...(confirming ? { confirm: { type: 'boolean', title: 'Save the changes' } } : {}),
                ...(decide
                  ? {
                      moveProgramme: {
                        type: 'boolean',
                        title: 'Move the activities along with the first day',
                      },
                    }
                  : {}),
              })
            : undefined
        if (reply) {
          if (!reply.accepted || (confirming && reply.answers.confirm !== true)) {
            return textResult('Cancelled. Nothing was changed.')
          }
          if (decide) {
            move = reply.answers.moveProgramme === true
            if (!fits(move)) return outside()
          }
        } else if (confirming && confirm !== true) {
          return textResult(
            `Not changed yet.\n${summary}\nShow this to the user. If they agree, repeat the request with confirm set to true.`,
          )
        }

        const { body } = await ctx.client.patch<Period>(`/periods/${period.id}`, {
          body: {
            ...(edits.periodName !== undefined ? { description: edits.periodName } : {}),
            ...(edits.start ? { start: edits.start } : {}),
            ...(edits.end ? { end: edits.end } : {}),
            ...(startMoves ? { moveScheduleEntries: move === true } : {}),
          },
          camp: camp.id,
        })
        return dataResult('Period changed.', {
          camp: campLabel(camp),
          period: {
            ...(body.description ? { description: body.description } : {}),
            start: body.start,
            end: body.end,
            days: daysBetween(body.start, body.end),
          },
          ...(startMoves ? { activities: move ? 'moved along' : 'kept on their dates' } : {}),
        })
      }),
  )
}
