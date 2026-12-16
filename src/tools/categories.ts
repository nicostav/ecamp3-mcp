import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { LookupError } from '../client/errors.js'
import type { Category } from '../client/types.js'
import { ask, type Question } from './ask.js'
import { loadCamps } from './camps.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'

const normalize = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ')
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

/** Colours a user can name; any `#RRGGBB` value works too. */
export const COLORS: Record<string, string> = {
  Red: '#E53935',
  Orange: '#FB8C00',
  Yellow: '#FDD835',
  Green: '#4DBB52',
  Blue: '#1E88E5',
  Purple: '#8E24AA',
  Pink: '#EC407A',
  Brown: '#795548',
  Grey: '#9E9E9E',
}

/** How the numbering of the activities of a category is called, and eCamp's value for it. */
export const NUMBERING: Record<string, string> = {
  numbers: '1',
  'lowercase letters': 'a',
  'capital letters': 'A',
  'lowercase roman numerals': 'i',
  'capital roman numerals': 'I',
  none: '-',
}

/** Pure: a colour name or `#RRGGBB` as the hex value eCamp stores, or `undefined` if unknown. */
export function toHex(value: string): string | undefined {
  const v = value.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toUpperCase()
  const name = Object.keys(COLORS).find((k) => k.toLowerCase() === v.toLowerCase())
  return name ? COLORS[name] : undefined
}

/** Pure: a colour as the user knows it: its name when it is one of ours, otherwise the hex. */
export function colorName(hex: string): string {
  return Object.keys(COLORS).find((k) => COLORS[k]!.toLowerCase() === hex.toLowerCase()) ?? hex
}

/** Pure: the user's word for a numbering value. */
export const numberingName = (value: string): string =>
  Object.keys(NUMBERING).find((k) => NUMBERING[k] === value) ?? value

/** Pure: the numbering value for the user's word, or `undefined` if unknown. */
export function toNumbering(value: string): string | undefined {
  const wanted = normalize(value)
  const name = Object.keys(NUMBERING).find((k) => k === wanted)
  return name ? NUMBERING[name] : undefined
}

export const categoryLabel = (c: Pick<Category, 'name' | 'short'>): string =>
  `${c.name} (${c.short})`

/** Pure: the category a user means, by its name or its short name. */
export function resolveCategory<T extends Pick<Category, 'name' | 'short'>>(
  query: string,
  categories: readonly T[],
): T {
  const wanted = normalize(query)
  const list = categories.map((c) => JSON.stringify(categoryLabel(c))).join(', ')
  const pick = (matches: T[]): T | undefined => {
    if (matches.length > 1) {
      throw new LookupError(
        `${JSON.stringify(query)} matches several categories: ${list}. Ask which one is meant.`,
      )
    }
    return matches[0]
  }
  const hit =
    pick(categories.filter((c) => normalize(categoryLabel(c)) === wanted)) ??
    pick(categories.filter((c) => normalize(c.name) === wanted)) ??
    pick(categories.filter((c) => normalize(c.short) === wanted)) ??
    pick(categories.filter((c) => normalize(c.name).includes(wanted)))
  if (!hit)
    throw new LookupError(`No category matches ${JSON.stringify(query)}. Categories: ${list}.`)
  return hit
}

export interface CategoryDraft {
  name?: string
  short?: string
  color?: string
  numbering?: string
}
const KEYS = ['short', 'name', 'color', 'numbering'] as const

/** Pure: what is wrong with the given details, in plain words. */
export function categoryProblems(draft: CategoryDraft): string[] {
  const out: string[] = []
  if (draft.name !== undefined && draft.name.length > 32)
    out.push('The name is at most 32 characters.')
  if (draft.short !== undefined && draft.short.length > 16) {
    out.push('The short name is at most 16 characters.')
  }
  if (draft.color !== undefined && !toHex(draft.color)) {
    out.push(
      `Unknown colour ${JSON.stringify(draft.color)}. Use ${Object.keys(COLORS).join(', ')} or a value like #4DBB52.`,
    )
  }
  if (draft.numbering !== undefined && !toNumbering(draft.numbering)) {
    out.push(
      `Unknown numbering ${JSON.stringify(draft.numbering)}. Use ${Object.keys(NUMBERING).join(', ')}.`,
    )
  }
  return out
}

const QUESTIONS: Record<(typeof KEYS)[number], { question: Question; need: string }> = {
  short: {
    question: { type: 'string', title: 'Short name', description: 'e.g. LS', maxLength: 16 },
    need: 'the short name, e.g. "LS" (at most 16 characters)',
  },
  name: {
    question: { type: 'string', title: 'Name', description: 'e.g. Lagersport', maxLength: 32 },
    need: 'the name, e.g. "Lagersport" (at most 32 characters)',
  },
  color: {
    question: { type: 'string', title: 'Colour', enum: Object.keys(COLORS) },
    need: `the colour: ${Object.keys(COLORS).join(', ')}`,
  },
  numbering: {
    question: { type: 'string', title: 'Numbering', enum: Object.keys(NUMBERING) },
    need: `the numbering: ${Object.keys(NUMBERING).join(', ')}`,
  },
}

const view = (c: Category) => ({
  name: c.name,
  short: c.short,
  color: colorName(c.color),
  numbering: numberingName(c.numberingStyle),
})

const inputs = {
  name: z.string().optional().describe('Full name, at most 32 characters, e.g. "Lagersport"'),
  short: z.string().optional().describe('Short name, at most 16 characters, e.g. "LS"'),
  color: z
    .string()
    .optional()
    .describe(`One of ${Object.keys(COLORS).join(', ')}, or a hex value like "#4DBB52"`),
  numbering: z
    .string()
    .optional()
    .describe(`How activities are numbered: ${Object.keys(NUMBERING).join(', ')}`),
}

export function registerCategoryTools(server: McpServer, ctx: ToolContext): void {
  const annotations = {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: true,
  }

  server.registerTool(
    'add_category',
    {
      title: 'Add a category to a camp',
      description:
        'Add a category (a type of programme such as sports or meals, with a short name, a ' +
        'colour and a numbering style) to an existing camp. Use it when the user wants a new ' +
        'kind of activity in a camp; do not use it to change a category. Call it right away: ' +
        'it asks the user for the camp and for every detail that is missing, so do not ask in ' +
        'the chat beforehand. Pass only what the user has said. The numbering is numbers unless ' +
        'the user says otherwise and is not asked. Nothing is added until the user has ' +
        'confirmed the summary shown.',
      inputSchema: {
        camp: z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"'),
        ...inputs,
        confirm: z
          .boolean()
          .optional()
          .describe('Set to true only after the user has agreed to the summary shown'),
      },
      annotations: { ...annotations, idempotentHint: false },
    },
    ({ camp: query, confirm, ...input }) =>
      runTool(ctx, async () => {
        const draft: CategoryDraft = {}
        const take = (source: Record<string, unknown>): void => {
          for (const key of KEYS) {
            const value = text(source[key])
            if (value) draft[key] = value
          }
        }
        take(input)
        const wrong = categoryProblems(draft)
        if (wrong.length) return inputError(wrong.join(' '))

        const camps = await loadCamps(ctx, await ctx.client.currentUserIri())
        if (camps.length === 0) return textResult('You have no camps to add a category to.')
        const labels = camps.map(campLabel)
        let camp = text(query) ? resolveCamp(text(query)!, camps) : undefined

        const missing = KEYS.filter((key) => key !== 'numbering' && !draft[key])
        if (!camp || missing.length) {
          const questions: Record<string, Question> = {
            ...(camp ? {} : { camp: { type: 'string', title: 'Camp', enum: labels } }),
            ...Object.fromEntries(missing.map((key) => [key, QUESTIONS[key].question])),
          }
          const reply = await ask(
            server,
            camp ? campLabel(camp) : 'Which camp, and which category?',
            questions,
            Object.keys(questions),
          )
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was added.')
          if (!reply) {
            const needs = [
              ...(camp ? [] : [`which camp: ${labels.map((l) => JSON.stringify(l)).join(', ')}`]),
              ...missing.map((key) => QUESTIONS[key].need),
            ]
            return textResult(
              `Not added yet. Ask the user for: ${needs.join('; ')}. Then repeat the request with all details.`,
            )
          }
          take(reply.answers)
          const again = categoryProblems(draft)
          if (again.length) return inputError(again.join(' '))
          const picked = reply.answers.camp
          if (!camp && typeof picked === 'string') camp = resolveCamp(picked, camps)
        }
        if (!camp || !draft.name || !draft.short || !draft.color) {
          return textResult('Not added: some details are still missing.')
        }
        const numbering = draft.numbering ?? 'numbers'

        const summary = [
          `Camp: ${campLabel(camp)}`,
          '',
          `Name: ${draft.name}`,
          `Short name: ${draft.short}`,
          `Colour: ${colorName(toHex(draft.color)!)}`,
          `Numbering: ${numbering}`,
        ].join('\n')
        const reply = await ask(server, summary, {
          confirm: { type: 'boolean', title: 'Add the category' },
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

        const { body } = await ctx.client.post<Category>('/categories', {
          body: {
            camp: ctx.hal.iris.toIri(`/camps/${camp.id}`),
            short: draft.short,
            name: draft.name,
            color: toHex(draft.color),
            numberingStyle: toNumbering(numbering),
            preferredContentTypes: [],
          },
          camp: camp.id,
        })
        return dataResult('Category added.', { camp: campLabel(camp), category: view(body) })
      }),
  )

  server.registerTool(
    'update_category',
    {
      title: 'Change a category',
      description:
        'Change the name, short name, colour or numbering of an existing category of a camp. ' +
        'Use it when the user wants to change how a kind of activity is called or looks; do ' +
        'not use it to add a category. Call it right away: it asks the user for the camp and ' +
        'category when missing. Pass only what the user said. When the user names something ' +
        'to change but gives no new value, list it in askFor: the user is then asked in a ' +
        'form. Nothing is changed until the user has confirmed the changes shown.',
      inputSchema: {
        camp: z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"'),
        category: z
          .string()
          .optional()
          .describe('Name or short name of the category, e.g. "Lagersport" or "LS"'),
        ...inputs,
        askFor: z
          .array(z.enum(KEYS))
          .optional()
          .describe('Details the user wants to change but gave no new value for'),
        confirm: z
          .boolean()
          .optional()
          .describe('Set to true only after the user has agreed to the changes shown'),
      },
      annotations: { ...annotations, idempotentHint: true },
    },
    ({ camp: campQuery, category: categoryQuery, askFor, confirm, ...input }) =>
      runTool(ctx, async () => {
        const edits: CategoryDraft = {}
        const take = (source: Record<string, unknown>): void => {
          for (const key of KEYS) {
            const value = text(source[key])
            if (value) edits[key] = value
          }
        }
        take(input)
        const wrong = categoryProblems(edits)
        if (wrong.length) return inputError(wrong.join(' '))

        const camps = await loadCamps(ctx, await ctx.client.currentUserIri())
        if (camps.length === 0) return textResult('You have no camps to change.')
        const labels = camps.map(campLabel)
        let camp = text(campQuery) ? resolveCamp(text(campQuery)!, camps) : undefined

        const wanted = (askFor ?? []).filter((key) => !edits[key])
        if (!camp || wanted.length) {
          const questions: Record<string, Question> = {
            ...(camp ? {} : { camp: { type: 'string', title: 'Camp', enum: labels } }),
            ...Object.fromEntries(
              wanted.map((key) => [
                key,
                {
                  ...QUESTIONS[key].question,
                  title: `New ${QUESTIONS[key].question.title.toLowerCase()}`,
                },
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
          if (!reply) {
            const needs = [
              ...(camp ? [] : [`which camp: ${labels.map((l) => JSON.stringify(l)).join(', ')}`]),
              ...wanted.map((key) => `the new ${QUESTIONS[key].need.replace(/^the /, '')}`),
            ]
            return textResult(
              `Not changed yet. Ask the user for: ${needs.join('; ')}. Then repeat the request with all details.`,
            )
          }
          take(reply.answers)
          const again = categoryProblems(edits)
          if (again.length) return inputError(again.join(' '))
          const picked = reply.answers.camp
          if (!camp && typeof picked === 'string') camp = resolveCamp(picked, camps)
        }
        if (!camp) return textResult('Cancelled. Nothing was changed.')

        const { items } = await ctx.hal.getCollection<Category>('/categories', {
          camp: ctx.hal.iris.toIri(`/camps/${camp.id}`),
        })
        if (items.length === 0) return textResult('This camp has no categories.')
        let category = text(categoryQuery)
          ? resolveCategory(text(categoryQuery)!, items)
          : undefined
        if (!category) {
          const options = items.map(categoryLabel)
          const reply = await ask(
            server,
            campLabel(camp),
            { category: { type: 'string', title: 'Category', enum: options } },
            ['category'],
          )
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was changed.')
          const picked = reply?.accepted ? reply.answers.category : undefined
          if (typeof picked !== 'string') {
            return textResult(
              `Not changed yet. Ask the user which category: ${options.map((o) => JSON.stringify(o)).join(', ')}.`,
            )
          }
          category = items[options.indexOf(picked)]
        }
        if (!category) return textResult('Cancelled. Nothing was changed.')

        if (Object.keys(edits).length === 0) {
          return textResult('Nothing to change was given. Ask the user what they want to change.')
        }
        const after = {
          name: edits.name ?? category.name,
          short: edits.short ?? category.short,
          color: edits.color ? toHex(edits.color)! : category.color,
          numberingStyle: edits.numbering ? toNumbering(edits.numbering)! : category.numberingStyle,
        }
        const changes: string[] = []
        const diff = (label: string, before: string, next: string): void => {
          if (before !== next) changes.push(`${label}: ${before} → ${next}`)
        }
        diff('Name', category.name, after.name)
        diff('Short name', category.short, after.short)
        diff('Colour', colorName(category.color), colorName(after.color))
        diff(
          'Numbering',
          numberingName(category.numberingStyle),
          numberingName(after.numberingStyle),
        )
        if (changes.length === 0) {
          return textResult('The category already has these values. Nothing was changed.')
        }

        const summary = [
          `Camp: ${campLabel(camp)}`,
          `Category: ${categoryLabel(category)}`,
          '',
          ...changes,
        ].join('\n')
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

        const { body } = await ctx.client.patch<Category>(`/categories/${category.id}`, {
          body: {
            ...(after.name !== category.name ? { name: after.name } : {}),
            ...(after.short !== category.short ? { short: after.short } : {}),
            ...(after.color !== category.color ? { color: after.color } : {}),
            ...(after.numberingStyle !== category.numberingStyle
              ? { numberingStyle: after.numberingStyle }
              : {}),
          },
          camp: camp.id,
        })
        return dataResult('Category changed.', { camp: campLabel(camp), category: view(body) })
      }),
  )
}
