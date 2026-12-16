import { randomUUID } from 'node:crypto'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { LookupError } from '../client/errors.js'
import { linkHref, type HalResource } from '../client/hal.js'
import type { ContentNode, MaterialItem, MaterialList } from '../client/types.js'
import { htmlToMarkdown, markdownToHtml } from '../render/html.js'
import type { ActivityInfo } from './activities.js'
import { kindOf, labelOf } from './content.js'
import { choice, confirmWrite, fillIn, normalize, text, type Need } from './flow.js'
import { pickActivity } from './programme.js'
import { campLabel } from './resolve.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'

type Data = Record<string, unknown>
const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const records = (value: unknown): Data[] =>
  Array.isArray(value) ? value.filter((v): v is Data => typeof v === 'object' && v !== null) : []
const clip = (value: string, max = 300): string =>
  value.length > max ? `${value.slice(0, max).trimEnd()}…` : value

const annotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
const campField = z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"')
const activityField = z.string().optional().describe('Title of the activity')
const confirmField = z
  .boolean()
  .optional()
  .describe('Set to true only after the user has agreed to the summary shown')

const textNeed: Need = {
  question: {
    type: 'string',
    title: 'Text',
    description: 'You can use **bold**, *italic*, lists and paragraphs',
  },
  need: 'the text',
}

/** Pure: where new content goes: the first slot of the activity's layout, after what is there. */
export function placement(nodes: readonly ContentNode[]): {
  parent: string
  slot: string
  position: number
} {
  const layout =
    nodes.find((n) => kindOf(n) === 'responsive_layouts') ??
    nodes.find((n) => !linkHref(n, 'parent'))
  const parent = layout ? linkHref(layout, 'self') : undefined
  if (!layout || !parent) throw new LookupError('This activity has no place for content yet.')
  const first = [...records(layout.data?.columns), ...records(layout.data?.items)][0]
  const slot = str(first?.slot) || '1'
  const taken = nodes
    .filter((n) => linkHref(n, 'parent') === parent && (n.slot ?? '') === slot)
    .map((n) => n.position)
  return { parent, slot, position: taken.length ? Math.max(...taken) + 1 : 0 }
}

/** Pure: the text blocks of an activity with distinct labels (`Notes`, `Notes (2)`). */
export function textSections(
  nodes: readonly ContentNode[],
): { label: string; node: ContentNode }[] {
  const blocks = nodes.filter((n) => kindOf(n) === 'single_texts')
  const seen = new Map<string, number>()
  return blocks.map((node) => {
    const base = labelOf(node) || 'Text'
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return { label: n === 1 ? base : `${base} (${n})`, node }
  })
}

/** Pure: the block a user means, by its name. */
export function resolveSection<T extends { label: string }>(
  query: string,
  sections: readonly T[],
): T {
  const wanted = normalize(query)
  const list = sections.map((s) => JSON.stringify(s.label)).join(', ')
  const exact = sections.filter((s) => normalize(s.label) === wanted)
  const matches = exact.length ? exact : sections.filter((s) => normalize(s.label).includes(wanted))
  if (matches.length === 1) return matches[0] as T
  throw new LookupError(
    matches.length === 0
      ? `No text block matches ${JSON.stringify(query)}. Text blocks: ${list || 'none'}.`
      : `${JSON.stringify(query)} matches several text blocks: ${list}. Ask which one is meant.`,
  )
}

interface Row {
  id: string
  time: string
  programHtml: string
  responsible: string
  position: number
}

/** Pure: the rows of a storyboard in order (numbered from 1 by the caller). */
export function storyboardRows(node: ContentNode): Row[] {
  const sections = (node.data?.sections ?? {}) as Record<string, Data>
  return Object.entries(sections)
    .map(([id, s]) => ({
      id,
      time: str(s.column1),
      programHtml: str(s.column2Html),
      responsible: str(s.column3),
      position: Number(s.position ?? 0),
    }))
    .sort((a, b) => a.position - b.position)
}

const rowText = (r: Row): string =>
  [
    r.time,
    htmlToMarkdown(r.programHtml).replace(/\s*\n+\s*/g, ' '),
    r.responsible && `(${r.responsible})`,
  ]
    .filter(Boolean)
    .join(' | ') || '(empty)'

const isEmptyRow = (r: Row): boolean => !r.time && !htmlToMarkdown(r.programHtml) && !r.responsible

async function loadNodes(ctx: ToolContext, activity: ActivityInfo): Promise<ContentNode[]> {
  if (!activity.root) throw new LookupError('This activity has no content yet.')
  return (await ctx.hal.getCollection<ContentNode>('/content_nodes', { root: activity.root })).items
}

async function contentTypeIri(ctx: ToolContext, name: string): Promise<string> {
  const types = await ctx.hal.getCollection<HalResource & { name: string }>('/content_types')
  const type = types.items.find((t) => t.name === name)
  const href = type ? linkHref(type, 'self') : undefined
  if (!href) throw new LookupError(`eCamp has no content type ${JSON.stringify(name)}.`)
  return href
}

/** Read a node back; the stored HTML when it differs from what was sent. */
async function storedDifference(
  ctx: ToolContext,
  kind: string,
  id: string,
  sent: string,
  pick: (data: Data | null) => string,
): Promise<string | undefined> {
  const stored = await ctx.hal.getResource<ContentNode>(`/content_node/${kind}/${id}`)
  const html = pick(stored.data)
  return html === sent ? undefined : htmlToMarkdown(html)
}

const DIFFERS = 'eCamp stored the text slightly differently; this is the stored version.'

export function registerContentWriteTools(server: McpServer, ctx: ToolContext): void {
  // --- add_text_section -------------------------------------------------------------------
  server.registerTool(
    'add_text_section',
    {
      title: 'Add a text block to an activity',
      description:
        'Add a new text block (a heading and some text) to the content of an activity. Use it ' +
        'when the user wants to write something into an activity that has no fitting block ' +
        'yet; to change an existing block use the tool that edits text blocks. Text may use ' +
        'Markdown: **bold**, *italic*, lists and paragraphs. Call it right away: it asks the ' +
        'user for the camp, the activity and the text when missing, so do not ask in the chat ' +
        'beforehand. Pass only what the user said. Nothing is written until the user has ' +
        'confirmed the summary shown.',
      inputSchema: {
        camp: campField,
        activity: activityField,
        title: z.string().optional().describe('Heading of the block, e.g. "Ablauf". Not asked.'),
        text: z.string().optional().describe('The text, in Markdown'),
        confirm: confirmField,
      },
      annotations: { ...annotations, idempotentHint: false },
    },
    ({ camp: campQuery, activity: activityQuery, confirm, ...input }) =>
      runTool(ctx, async () => {
        const words = { cancelled: 'Cancelled. Nothing was added.', notYet: 'Not added yet.' }
        let body = text(input.text)
        const title = text(input.title)
        if (title && title.length > 32) return inputError('The heading is at most 32 characters.')
        const picked = await pickActivity(
          ctx,
          server,
          { camp: campQuery, activity: activityQuery, extra: body ? {} : { text: textNeed } },
          words,
          'You have no camps to add text to.',
        )
        if ('stop' in picked) return picked.stop
        const { camp, activity, answers } = picked
        body = text(answers.text) ?? body
        if (!body) return textResult(words.cancelled)

        const nodes = await loadNodes(ctx, activity)
        const place = placement(nodes)
        const html = markdownToHtml(body)
        const summary = [
          `Camp: ${campLabel(camp)}`,
          `Activity: ${activity.title}`,
          `Heading: ${title ?? 'Notes'}`,
          '',
          clip(body, 600),
        ].join('\n')
        const stop = await confirmWrite(server, summary, 'Add the text', confirm, words)
        if (stop) return stop

        const { body: created } = await ctx.client.post<ContentNode>('/content_node/single_texts', {
          body: {
            parent: place.parent,
            slot: place.slot,
            position: place.position,
            contentType: await contentTypeIri(ctx, 'Notes'),
            ...(title ? { instanceName: title } : {}),
            data: { html },
          },
          camp: camp.id,
        })
        const stored = await storedDifference(ctx, 'single_texts', created.id, html, (d) =>
          str(d?.html),
        )
        return dataResult(stored === undefined ? 'Text added.' : `Text added. ${DIFFERS}`, {
          camp: campLabel(camp),
          activity: activity.title,
          section: title ?? 'Notes',
          text: stored ?? body,
        })
      }),
  )

  // --- update_text_section ----------------------------------------------------------------
  server.registerTool(
    'update_text_section',
    {
      title: 'Change a text block of an activity',
      description:
        'Replace or extend the text of an existing text block of an activity, e.g. its notes ' +
        'or story context. The block is given by its name. Use it when the user wants to ' +
        'write into, correct or add to a text block that already exists. Text may use ' +
        'Markdown. Call it right away: it asks the user for the camp, the activity, the block ' +
        'and the text when missing, so do not ask in the chat beforehand. Pass only what the ' +
        'user said. Nothing is changed until the user has confirmed the summary shown.',
      inputSchema: {
        camp: campField,
        activity: activityField,
        section: z.string().optional().describe('Name of the text block, e.g. "Notes"'),
        text: z.string().optional().describe('The new text, in Markdown'),
        mode: z
          .enum(['replace', 'append'])
          .optional()
          .describe('replace (default): the text replaces the old one; append: it is added after'),
        confirm: confirmField,
      },
      annotations: { ...annotations, idempotentHint: true },
    },
    ({
      camp: campQuery,
      activity: activityQuery,
      section: sectionQuery,
      mode,
      confirm,
      ...input
    }) =>
      runTool(ctx, async () => {
        const words = { cancelled: 'Cancelled. Nothing was changed.', notYet: 'Not changed yet.' }
        let body = text(input.text)
        const picked = await pickActivity(
          ctx,
          server,
          { camp: campQuery, activity: activityQuery, extra: body ? {} : { text: textNeed } },
          words,
          'You have no camps to change.',
        )
        if ('stop' in picked) return picked.stop
        const { camp, activity, answers } = picked
        body = text(answers.text) ?? body
        if (!body) return textResult(words.cancelled)

        const sections = textSections(await loadNodes(ctx, activity))
        if (sections.length === 0) {
          return textResult('This activity has no text block. Add one instead.')
        }
        let section = text(sectionQuery) ? resolveSection(text(sectionQuery)!, sections) : undefined
        if (!section && sections.length === 1) section = sections[0]
        if (!section) {
          const options = sections.map((s) => s.label)
          const more = await fillIn(
            server,
            `${campLabel(camp)}: ${activity.title}`,
            { section: choice('Text block', options, 'which text block') },
            words,
          )
          if ('stop' in more) return more.stop
          section = sections[options.indexOf(String(more.answers.section))]
        }
        if (!section) return textResult(words.cancelled)

        const before = str(section.node.data?.html)
        const html = mode === 'append' ? before + markdownToHtml(body) : markdownToHtml(body)
        const old = htmlToMarkdown(before)
        const summary = [
          `Camp: ${campLabel(camp)}`,
          `Activity: ${activity.title}`,
          `Text block: ${section.label}`,
          '',
          ...(old ? [`Before: ${clip(old)}`] : []),
          `${mode === 'append' ? 'Added' : 'After'}: ${clip(body, 600)}`,
        ].join('\n')
        const stop = await confirmWrite(server, summary, 'Save the text', confirm, words)
        if (stop) return stop

        await ctx.client.patch(`/content_node/single_texts/${section.node.id}`, {
          body: { data: { html } },
          camp: camp.id,
        })
        const stored = await storedDifference(ctx, 'single_texts', section.node.id, html, (d) =>
          str(d?.html),
        )
        return dataResult(stored === undefined ? 'Text saved.' : `Text saved. ${DIFFERS}`, {
          camp: campLabel(camp),
          activity: activity.title,
          section: section.label,
          text: stored ?? htmlToMarkdown(html),
        })
      }),
  )

  // --- update_storyboard ------------------------------------------------------------------
  const FIELDS = ['time', 'program', 'responsible'] as const
  server.registerTool(
    'update_storyboard',
    {
      title: 'Edit the storyboard of an activity',
      description:
        'Add a row to the storyboard (the table with time, program and responsible) of an ' +
        'activity, or change a row. Use it when the user describes the course of an activity ' +
        'step by step. A row has a time (e.g. "09:00"), a program text (Markdown) and a ' +
        'responsible (free text). Call it right away: it asks the user for the camp, the ' +
        'activity and missing details, so do not ask in the chat beforehand. Pass only what ' +
        'the user said. When the user wants to change a detail but gave no new value, list it ' +
        'in askFor. Nothing is changed until the user has confirmed the summary shown.',
      inputSchema: {
        camp: campField,
        activity: activityField,
        action: z
          .enum(['add', 'change'])
          .optional()
          .describe('add: a new row at the end (default); change: edit an existing row'),
        row: z.number().int().positive().optional().describe('Number of the row to change, from 1'),
        time: z.string().optional().describe('Time or duration, e.g. "09:00"'),
        program: z.string().optional().describe('What happens, in Markdown'),
        responsible: z.string().optional().describe('Who is responsible, e.g. "Anna"'),
        askFor: z
          .array(z.enum(FIELDS))
          .optional()
          .describe('Details the user wants to set but gave no value for'),
        confirm: confirmField,
      },
      annotations: { ...annotations, idempotentHint: false },
    },
    ({ camp: campQuery, activity: activityQuery, action, row, askFor, confirm, ...input }) =>
      runTool(ctx, async () => {
        const words = { cancelled: 'Cancelled. Nothing was changed.', notYet: 'Not changed yet.' }
        const change = action === 'change'
        let time = typeof input.time === 'string' ? input.time.trim() : undefined
        let program = text(input.program)
        let responsible =
          typeof input.responsible === 'string' ? input.responsible.trim() : undefined
        const given = (): boolean =>
          time !== undefined || program !== undefined || responsible !== undefined

        const wanted = new Set(askFor ?? [])
        if (time !== undefined) wanted.delete('time')
        if (program !== undefined) wanted.delete('program')
        if (responsible !== undefined) wanted.delete('responsible')
        const extra: Record<string, Need> = {
          ...(wanted.has('time')
            ? { time: { question: { type: 'string', title: 'Time' }, need: 'the time' } }
            : {}),
          ...(wanted.has('program') || (!change && !given())
            ? { program: { question: { type: 'string', title: 'Program' }, need: 'the program' } }
            : {}),
          ...(wanted.has('responsible')
            ? {
                responsible: {
                  question: { type: 'string', title: 'Responsible' },
                  need: 'who is responsible',
                },
              }
            : {}),
        }
        const picked = await pickActivity(
          ctx,
          server,
          { camp: campQuery, activity: activityQuery, extra },
          words,
          'You have no camps to change.',
        )
        if ('stop' in picked) return picked.stop
        const { camp, activity, answers } = picked
        if (typeof answers.time === 'string') time = answers.time.trim()
        if (typeof answers.program === 'string') program = answers.program.trim()
        if (typeof answers.responsible === 'string') responsible = answers.responsible.trim()
        if (!given()) return textResult('Nothing to change was given. Ask the user what to enter.')

        const boards = (await loadNodes(ctx, activity)).filter((n) => kindOf(n) === 'storyboards')
        if (boards.length === 0) return textResult('This activity has no storyboard.')
        let board = boards[0]!
        if (boards.length > 1) {
          const options = boards.map((b, i) => b.instanceName || `Storyboard ${i + 1}`)
          const more = await fillIn(
            server,
            `${campLabel(camp)}: ${activity.title}`,
            { board: choice('Storyboard', options, 'which storyboard') },
            words,
          )
          if ('stop' in more) return more.stop
          board = boards[options.indexOf(String(more.answers.board))] ?? board
        }
        const rows = storyboardRows(board)

        let target: Row | undefined
        if (change) {
          if (rows.length === 0) return textResult('The storyboard has no rows yet. Add one.')
          if (row !== undefined) {
            target = rows[row - 1]
            if (!target) {
              throw new LookupError(
                `The storyboard has ${rows.length} row(s); there is no row ${row}.`,
              )
            }
          } else if (rows.length === 1) {
            target = rows[0]
          } else {
            const options = rows.map((r, i) => `${i + 1}. ${rowText(r)}`)
            const more = await fillIn(
              server,
              `${campLabel(camp)}: ${activity.title}`,
              { row: choice('Row', options, 'which row') },
              words,
            )
            if ('stop' in more) return more.stop
            target = rows[options.indexOf(String(more.answers.row))]
          }
          if (!target) return textResult(words.cancelled)
        } else {
          // A new storyboard has one empty row: fill it instead of adding below it.
          target = rows.length === 1 && isEmptyRow(rows[0]!) ? rows[0] : undefined
        }

        const programHtml = program !== undefined ? markdownToHtml(program) : undefined
        const next: Row = {
          id: target?.id ?? randomUUID(),
          time: time ?? target?.time ?? '',
          programHtml: programHtml ?? target?.programHtml ?? '',
          responsible: responsible ?? target?.responsible ?? '',
          position:
            target?.position ?? (rows.length ? Math.max(...rows.map((r) => r.position)) + 1 : 0),
        }
        const summary = [
          `Camp: ${campLabel(camp)}`,
          `Activity: ${activity.title}`,
          '',
          ...(target && !isEmptyRow(target)
            ? [
                `Row ${rows.indexOf(target) + 1} before: ${rowText(target)}`,
                `Row after: ${rowText(next)}`,
              ]
            : [`New row: ${rowText(next)}`]),
        ].join('\n')
        const stop = await confirmWrite(
          server,
          summary,
          target && !isEmptyRow(target) ? 'Save the row' : 'Add the row',
          confirm,
          words,
        )
        if (stop) return stop

        await ctx.client.patch(`/content_node/storyboards/${board.id}`, {
          body: {
            data: {
              sections: {
                ...Object.fromEntries(
                  rows.map((r) => [
                    r.id,
                    {
                      column1: r.time,
                      column2Html: r.programHtml,
                      column3: r.responsible,
                      position: r.position,
                    },
                  ]),
                ),
                [next.id]: {
                  column1: next.time,
                  column2Html: next.programHtml,
                  column3: next.responsible,
                  position: next.position,
                },
              },
            },
          },
          camp: camp.id,
        })
        const stored = await storedDifference(ctx, 'storyboards', board.id, next.programHtml, (d) =>
          str(((d?.sections ?? {}) as Record<string, Data>)[next.id]?.column2Html),
        )
        const after = storyboardRows(
          await ctx.hal.getResource<ContentNode>(`/content_node/storyboards/${board.id}`),
        ).map((r, i) => ({
          row: i + 1,
          time: r.time,
          program: htmlToMarkdown(r.programHtml),
          responsible: r.responsible,
        }))
        return dataResult(
          stored === undefined ? 'Storyboard saved.' : `Storyboard saved. ${DIFFERS}`,
          {
            camp: campLabel(camp),
            activity: activity.title,
            storyboard: after,
          },
        )
      }),
  )

  // --- add_material_item ------------------------------------------------------------------
  server.registerTool(
    'add_material_item',
    {
      title: 'Add material to an activity',
      description:
        'Add an item to the material of an activity, e.g. 10 pieces of rope. The item goes ' +
        'into one of the camp\'s material lists (e.g. "Baumarkt"). Use it when the user says ' +
        'what an activity needs. Call it right away: it asks the user for the camp, the ' +
        'activity, the article and the list when missing, so do not ask in the chat ' +
        'beforehand. Pass only what the user said. Nothing is added until the user has ' +
        'confirmed the summary shown.',
      inputSchema: {
        camp: campField,
        activity: activityField,
        article: z.string().optional().describe('What is needed, e.g. "Seil"'),
        quantity: z.number().positive().optional().describe('How many, e.g. 10. Not asked.'),
        unit: z.string().optional().describe('Unit, e.g. "m" or "Stück". Not asked.'),
        list: z.string().optional().describe('Name of the material list, e.g. "Baumarkt"'),
        confirm: confirmField,
      },
      annotations: { ...annotations, idempotentHint: false },
    },
    ({ camp: campQuery, activity: activityQuery, list: listQuery, quantity, confirm, ...input }) =>
      runTool(ctx, async () => {
        const words = { cancelled: 'Cancelled. Nothing was added.', notYet: 'Not added yet.' }
        let article = text(input.article)
        const unit = text(input.unit)
        const picked = await pickActivity(
          ctx,
          server,
          {
            camp: campQuery,
            activity: activityQuery,
            extra: article
              ? {}
              : {
                  article: {
                    question: { type: 'string', title: 'Article', maxLength: 64 },
                    need: 'the article',
                  },
                },
          },
          words,
          'You have no camps to add material to.',
        )
        if ('stop' in picked) return picked.stop
        const { camp, data, activity, answers } = picked
        article = text(answers.article) ?? article
        if (!article) return textResult(words.cancelled)
        if (article.length > 64) return inputError('The article is at most 64 characters.')

        const lists = (
          await ctx.hal.getCollection<MaterialList>('/material_lists', { camp: data.campIri })
        ).items.filter((l) => l.name)
        if (lists.length === 0) {
          return textResult('This camp has no material list yet. A list has to be created first.')
        }
        let list: MaterialList | undefined
        if (text(listQuery)) {
          const wanted = normalize(text(listQuery)!)
          const names = lists.map((l) => JSON.stringify(l.name)).join(', ')
          const hits = lists.filter((l) => normalize(l.name ?? '') === wanted)
          const found = hits.length
            ? hits
            : lists.filter((l) => normalize(l.name ?? '').includes(wanted))
          if (found.length !== 1) {
            throw new LookupError(
              `${found.length ? 'Several' : 'No'} material lists match ${JSON.stringify(listQuery)}. Lists: ${names}.`,
            )
          }
          list = found[0]
        } else if (lists.length === 1) {
          list = lists[0]
        } else {
          const options = lists.map((l) => l.name ?? '')
          const more = await fillIn(
            server,
            `${campLabel(camp)}: ${activity.title}`,
            { list: choice('Material list', options, 'which material list') },
            words,
          )
          if ('stop' in more) return more.stop
          list = lists[options.indexOf(String(more.answers.list))]
        }
        if (!list) return textResult(words.cancelled)

        const nodes = await loadNodes(ctx, activity)
        const existing = nodes.find((n) => kindOf(n) === 'material_nodes')
        const amount = [quantity, unit].filter((v) => v !== undefined).join(' ')
        const summary = [
          `Camp: ${campLabel(camp)}`,
          `Activity: ${activity.title}`,
          `List: ${list.name}`,
          '',
          `Item: ${[amount, article].filter(Boolean).join(' ')}`,
          ...(existing ? [] : ['A material block is added to the activity.']),
        ].join('\n')
        const stop = await confirmWrite(server, summary, 'Add the item', confirm, words)
        if (stop) return stop

        let nodeIri = existing ? linkHref(existing, 'self') : undefined
        if (!nodeIri) {
          const place = placement(nodes)
          const { body } = await ctx.client.post<ContentNode>('/content_node/material_nodes', {
            body: { ...place, contentType: await contentTypeIri(ctx, 'Material') },
            camp: camp.id,
          })
          nodeIri = ctx.hal.iris.toIri(`/content_node/material_nodes/${body.id}`)
        }
        await ctx.client.post<MaterialItem>('/material_items', {
          body: {
            materialList: ctx.hal.iris.toIri(`/material_lists/${list.id}`),
            materialNode: nodeIri,
            article,
            ...(quantity !== undefined ? { quantity } : {}),
            ...(unit ? { unit } : {}),
            done: false,
          },
          camp: camp.id,
        })
        return dataResult('Material added.', {
          camp: campLabel(camp),
          activity: activity.title,
          list: list.name,
          item: [amount, article].filter(Boolean).join(' '),
        })
      }),
  )
}
