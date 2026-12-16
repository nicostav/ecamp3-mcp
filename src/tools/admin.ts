import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { LookupError } from '../client/errors.js'
import type { Camp, Category } from '../client/types.js'
import { daysBetween } from './activities.js'
import { ask, canAsk, type Answers, type Question } from './ask.js'
import { loadCamps } from './camps.js'
import { campLabel } from './resolve.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'

/** Name of the period when the user gives none. */
export const DEFAULT_PERIOD_NAME = 'Hauptlager'

/** Template value that means: create the camp without categories from a template. */
export const NO_TEMPLATE = 'none'

export interface CampDraft {
  title?: string
  shortTitle?: string
  motto?: string
  start?: string
  end?: string
  periodName?: string
  template?: string
  /** Further periods besides the main one, e.g. a preparation day. */
  more?: ExtraPeriod[]
}

export interface ExtraPeriod {
  periodName: string
  start: string
  end: string
}

export interface Template {
  id: string
  title: string
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const isDate = (value: string): boolean =>
  DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value)

const clean = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

/** Pure: what is wrong with the values given so far (ignores values that are still missing). */
export function problems(draft: CampDraft): string[] {
  const found: string[] = []
  const tooLong = (value: string | undefined, max: number, what: string): void => {
    if (value && value.length > max) found.push(`The ${what} can have at most ${max} characters.`)
  }
  tooLong(draft.title, 32, 'title')
  tooLong(draft.shortTitle, 32, 'short title')
  tooLong(draft.motto, 128, 'motto')
  tooLong(draft.periodName, 32, 'period name')
  for (const [what, value] of [
    ['start date', draft.start],
    ['end date', draft.end],
  ] as const) {
    if (value && !isDate(value)) found.push(`The ${what} must be a real date like 12.07.2027.`)
  }
  if (draft.start && draft.end && isDate(draft.start) && isDate(draft.end)) {
    if (draft.end < draft.start) found.push('The end date must not be before the start date.')
  }
  for (const extra of draft.more ?? []) {
    const name = JSON.stringify(extra.periodName)
    tooLong(extra.periodName, 32, `period name ${name}`)
    if (!isDate(extra.start) || !isDate(extra.end)) {
      found.push(`The dates of the period ${name} must be real dates like 12.07.2027.`)
    } else if (extra.end < extra.start) {
      found.push(`The period ${name} must not end before it starts.`)
    }
  }
  return found
}

/** Pure: all periods of a draft that has its main period, sorted by start. */
export function allPeriods(draft: {
  start: string
  end: string
  periodName: string
  more?: ExtraPeriod[]
}): ExtraPeriod[] {
  return [
    { periodName: draft.periodName, start: draft.start, end: draft.end },
    ...(draft.more ?? []),
  ].sort((a, b) => a.start.localeCompare(b.start))
}

/** Pure: the first pair of periods that overlap (periods of a camp must not), as a message. */
export function overlapProblem(periods: readonly ExtraPeriod[]): string | undefined {
  for (const [i, a] of periods.entries()) {
    for (const b of periods.slice(i + 1)) {
      if (a.start <= b.end && a.end >= b.start) {
        return `The periods ${JSON.stringify(a.periodName)} and ${JSON.stringify(b.periodName)} overlap. Periods of a camp must not overlap.`
      }
    }
  }
  return undefined
}

const span = (p: { start: string; end: string }): string =>
  p.start === p.end
    ? `${euDate(p.start)} (1 day)`
    : `${euDate(p.start)} – ${euDate(p.end)} (${daysBetween(p.start, p.end)} days)`

export interface Gap {
  key: 'title' | 'start' | 'end' | 'template'
  /** What to ask, for the chat. */
  need: string
  question: Question
}

/** Pure: the details still needed before a camp can be created. */
export function gaps(draft: CampDraft, templates: readonly Template[]): Gap[] {
  const found: Gap[] = []
  if (!draft.title) {
    found.push({
      key: 'title',
      need: 'the title of the camp (at most 32 characters)',
      question: { type: 'string', title: 'Title of the camp', maxLength: 32 },
    })
  }
  if (!draft.start) {
    found.push({
      key: 'start',
      need: 'the first day of the camp, e.g. 2027-07-12',
      question: { type: 'string', title: 'First day', description: 'e.g. 12.07.2027' },
    })
  }
  if (!draft.end) {
    found.push({
      key: 'end',
      need: 'the last day of the camp, e.g. 2027-07-19',
      question: { type: 'string', title: 'Last day', description: 'e.g. 19.07.2027' },
    })
  }
  if (!draft.template && templates.length) {
    const names = [...templates.map((t) => t.title), NO_TEMPLATE]
    found.push({
      key: 'template',
      need: `which template to start from: ${names.map((n) => JSON.stringify(n)).join(', ')} (the template sets the categories; "${NO_TEMPLATE}" creates the camp without)`,
      question: {
        type: 'string',
        title: 'Template (sets the categories)',
        enum: names,
      },
    })
  }
  return found
}

const normalize = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ')

/** Pure: the template meant by a name, or `null` for no template. */
export function resolveTemplate(name: string, templates: readonly Template[]): Template | null {
  const wanted = normalize(name)
  if (wanted === NO_TEMPLATE) return null
  const list = templates.map((t) => JSON.stringify(t.title)).join(', ')
  const exact = templates.filter((t) => normalize(t.title) === wanted)
  const found = exact.length ? exact : templates.filter((t) => normalize(t.title).includes(wanted))
  if (found.length === 1) return found[0] as Template
  throw new LookupError(
    found.length
      ? `"${name}" matches several templates: ${list}. Ask which one is meant.`
      : `No template matches "${name}". Templates: ${list}, or "${NO_TEMPLATE}".`,
  )
}

/** Pure: the body of the create request. */
export function campPayload(
  draft: Required<Pick<CampDraft, 'title' | 'start' | 'end' | 'periodName'>> & CampDraft,
  templateIri: string | null,
): Record<string, unknown> {
  return {
    title: draft.title,
    ...(draft.shortTitle ? { shortTitle: draft.shortTitle } : {}),
    ...(draft.motto ? { motto: draft.motto } : {}),
    printYSLogoOnPicasso: false,
    ...(templateIri ? { campPrototype: templateIri } : {}),
    periods: allPeriods(draft).map((p) => ({
      start: p.start,
      end: p.end,
      description: p.periodName,
    })),
  }
}

/** Pure: what would be created, as lines for the user to confirm. */
export function describeCamp(
  draft: Required<Pick<CampDraft, 'title' | 'start' | 'end' | 'periodName'>> & CampDraft,
  template: Template | null,
  duplicate: boolean,
): string {
  return [
    `Title: ${draft.title}`,
    ...(draft.shortTitle ? [`Short title: ${draft.shortTitle}`] : []),
    ...(draft.motto ? [`Motto: ${draft.motto}`] : []),
    ...allPeriods(draft).flatMap((p) => [`Period: ${p.periodName}`, `Dates: ${span(p)}`]),
    `Template: ${template ? template.title : 'none (no categories)'}`,
    ...(duplicate ? ['', 'Note: you already have a camp with this title.'] : []),
  ].join('\n')
}

/** Pure: `12.07.2027` (as typed in a form) to `2027-07-12`; other values stay as they are. */
export function isoDate(value: string): string {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value.trim())
  return match ? `${match[3]}-${match[2]!.padStart(2, '0')}-${match[1]!.padStart(2, '0')}` : value
}

/** Pure: `2027-07-12` to `12.07.2027` for display. */
export const euDate = (value: string): string => value.split('-').reverse().join('.')

const merge = (draft: CampDraft, answers: Answers): CampDraft => ({
  ...draft,
  ...Object.fromEntries(
    Object.entries(answers).flatMap(([key, value]) => {
      const text = clean(value)
      return text ? [[key, key === 'start' || key === 'end' ? isoDate(text) : text]] : []
    }),
  ),
})

const date = z.string().describe('Date as YYYY-MM-DD')

export function registerAdminTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'create_camp',
    {
      title: 'Create a camp',
      description:
        'Create a new camp with one main period (first and last day), and optionally further ' +
        'periods such as a preparation day (morePeriods). Use it when the user wants a ' +
        'new camp; do not use it to change an existing camp. Call it right away, even with no ' +
        'details at all: it asks the user for everything that is missing, so do not ask the ' +
        'user in the chat beforehand and do not look up templates first. Pass only what the ' +
        'user has said; leave out the rest, never guess. A template sets the categories of ' +
        'the new camp; give its name, or "none". Nothing is created until the user has ' +
        'confirmed the summary shown.',
      inputSchema: {
        title: z.string().optional().describe('Title, at most 32 characters, e.g. "Sola 2027"'),
        start: date.optional().describe('First day, e.g. "2027-07-12"'),
        end: date.optional().describe('Last day, inclusive, e.g. "2027-07-19"'),
        template: z
          .string()
          .optional()
          .describe('Name of the template (sets the categories), or "none"'),
        shortTitle: z.string().optional().describe('Optional short title, at most 32 characters'),
        motto: z.string().optional().describe('Optional motto, e.g. "Piraten"'),
        periodName: z
          .string()
          .optional()
          .describe(
            'Name of the period, only when the user names it; otherwise "Hauptlager" is used',
          ),
        morePeriods: z
          .array(
            z.object({
              name: z.string().describe('Name of the period, e.g. "Vorbereitungstag"'),
              start: z.string().describe('First day with the year, e.g. "2027-03-28"'),
              end: z.string().optional().describe('Last day; leave out for a single day'),
            }),
          )
          .optional()
          .describe(
            'Further periods the user mentions besides the main one, e.g. a preparation day before the camp',
          ),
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
    ({ confirm, morePeriods, ...input }) =>
      runTool(ctx, async () => {
        let draft: CampDraft = merge({}, input as Answers)
        const more = (morePeriods ?? []).flatMap((p) => {
          const name = clean(p.name)
          const start = clean(p.start)
          return name && start
            ? [{ periodName: name, start: isoDate(start), end: isoDate(clean(p.end) ?? start) }]
            : []
        })
        if (more.length) draft = { ...draft, more }
        const wrong = problems(draft)
        if (wrong.length) return inputError(wrong.join(' '))

        const me = await ctx.client.currentUserIri()
        const [camps, prototypes] = await Promise.all([
          loadCamps(ctx, me),
          ctx.hal.getCollection<Camp>('/camps', { isPrototype: true }),
        ])
        const templates: Template[] = prototypes.items.map((c) => ({ id: c.id, title: c.title }))

        // Missing details: ask in a form when the client can show one, otherwise in the chat.
        let missing = gaps(draft, templates)
        if (missing.length && canAsk(server)) {
          const reply = await ask(
            server,
            'Details of the new camp.',
            Object.fromEntries(missing.map((g) => [g.key, g.question])),
            missing.map((g) => g.key),
          )
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was created.')
          if (reply?.accepted) {
            draft = merge(draft, reply.answers)
            const again = problems(draft)
            if (again.length) return inputError(again.join(' '))
            missing = gaps(draft, templates)
          }
        }
        if (missing.length) {
          return textResult(
            `Not created yet. Ask the user for: ${missing.map((g) => g.need).join('; ')}. ` +
              'Then repeat the request with all details.',
          )
        }
        const ready = {
          ...draft,
          periodName: draft.periodName ?? DEFAULT_PERIOD_NAME,
        } as Required<Pick<CampDraft, 'title' | 'start' | 'end' | 'periodName'>> & CampDraft
        const overlap = overlapProblem(allPeriods(ready))
        if (overlap) return inputError(overlap)
        const template = draft.template ? resolveTemplate(draft.template, templates) : null

        // Confirmation: a form when possible (the user answers directly), else `confirm`.
        const summary = describeCamp(
          ready,
          template,
          camps.some((c) => normalize(c.title) === normalize(ready.title)),
        )
        const reply = await ask(server, summary, {
          confirm: { type: 'boolean', title: 'Create the camp' },
        })
        if (reply) {
          if (!reply.accepted || reply.answers.confirm !== true) {
            return textResult('Cancelled. Nothing was created.')
          }
        } else if (confirm !== true) {
          return textResult(
            `Not created yet.\n${summary}\nShow this to the user. If they agree, repeat the request with confirm set to true.`,
          )
        }

        const { body } = await ctx.client.post<Camp>('/camps', {
          body: campPayload(ready, template ? ctx.hal.iris.toIri(`/camps/${template.id}`) : null),
        })
        const categories = await ctx.hal.getCollection<Category>('/categories', {
          camp: ctx.hal.iris.toIri(`/camps/${body.id}`),
        })
        return dataResult('Camp created.', {
          name: campLabel({
            title: body.title,
            shortTitle: body.shortTitle,
            periods: allPeriods(ready),
          }),
          title: body.title,
          ...(body.motto ? { motto: body.motto } : {}),
          period: {
            description: ready.periodName,
            start: ready.start,
            end: ready.end,
            days: daysBetween(ready.start, ready.end),
          },
          ...(ready.more?.length
            ? {
                morePeriods: ready.more.map((p) => ({
                  description: p.periodName,
                  start: p.start,
                  end: p.end,
                  days: daysBetween(p.start, p.end),
                })),
              }
            : {}),
          template: template?.title ?? null,
          categories: categories.items.map((c) => `${c.short} ${c.name}`),
        })
      }),
  )
}
