import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { MaterialList } from '../client/types.js'
import { loadCamps } from './camps.js'
import { campNeed, choice, confirmWrite, fillIn, normalize, pickedCamp, text } from './flow.js'
import { LookupError } from '../client/errors.js'
import { linkHref } from '../client/hal.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'

/** Pure: what is wrong with a list name, in plain words. */
export const listNameProblems = (name: string | undefined): string[] =>
  name !== undefined && name.length > 32 ? ['The name is at most 32 characters.'] : []

/** Pure: the list a user means, by its name or part of it. */
export function resolveList<T extends Pick<MaterialList, 'name'>>(
  query: string,
  lists: readonly T[],
): T {
  const wanted = normalize(query)
  const names = lists.map((l) => JSON.stringify(l.name)).join(', ')
  const exact = lists.filter((l) => normalize(l.name ?? '') === wanted)
  const hits = exact.length ? exact : lists.filter((l) => normalize(l.name ?? '').includes(wanted))
  if (hits.length === 1) return hits[0] as T
  throw new LookupError(
    hits.length
      ? `${JSON.stringify(query)} matches several material lists: ${names}. Ask which one is meant.`
      : `No material list matches ${JSON.stringify(query)}. Lists: ${names || 'none'}.`,
  )
}

export function registerMaterialListTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_material_lists',
    {
      title: 'Material lists of a camp',
      description:
        'The material lists of a camp (e.g. "Baumarkt") with the number of items in each. Use ' +
        'it when the user asks which lists a camp has. Lists that belong to one person are ' +
        'marked as personal. To see the items themselves, look at the activities or the ' +
        'material summary of the camp.',
      inputSchema: {
        camp: z.string().describe('Name or title of the camp, e.g. "Sola 2027"'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ camp: campQuery }) =>
      runTool(ctx, async () => {
        const camps = await loadCamps(ctx, await ctx.client.currentUserIri())
        const camp = resolveCamp(campQuery, camps)
        const { items } = await ctx.hal.getCollection<MaterialList>('/material_lists', {
          camp: ctx.hal.iris.toIri(`/camps/${camp.id}`),
        })
        const lists = items
          .filter((l) => l.name)
          .map((l) => ({
            name: l.name,
            items: l.itemCount ?? 0,
            ...(linkHref(l, 'campCollaboration') ? { personal: true } : {}),
          }))
          .sort((a, b) => String(a.name).localeCompare(String(b.name)))
        return dataResult(`${lists.length} material list(s).`, { camp: campLabel(camp), lists })
      }),
  )

  server.registerTool(
    'add_material_list',
    {
      title: 'Add a material list to a camp',
      description:
        'Add a material list (a place to collect material for shopping or packing, such as ' +
        '"Baumarkt" or "Lebensmittel") to an existing camp. Use it when the user wants a new ' +
        'list for material; do not use it to add an item to a list. Call it right away: it ' +
        'asks the user for the camp and the name when missing, so do not ask in the chat ' +
        'beforehand. Pass only what the user has said. Nothing is added until the user has ' +
        'confirmed the summary shown.',
      inputSchema: {
        camp: z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"'),
        name: z.string().optional().describe('Name of the list, at most 32 characters'),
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
    ({ camp: campQuery, name: nameInput, confirm }) =>
      runTool(ctx, async () => {
        const words = { cancelled: 'Cancelled. Nothing was added.', notYet: 'Not added yet.' }
        let name = text(nameInput)
        if (listNameProblems(name).length) return inputError(listNameProblems(name).join(' '))

        const camps = await loadCamps(ctx, await ctx.client.currentUserIri())
        if (camps.length === 0) return textResult('You have no camps to add a list to.')
        let camp = text(campQuery) ? resolveCamp(text(campQuery)!, camps) : undefined

        const first = await fillIn(
          server,
          camp ? campLabel(camp) : 'Which camp, and which list?',
          {
            ...(camp ? {} : { camp: campNeed(camps) }),
            ...(name
              ? {}
              : {
                  name: {
                    question: { type: 'string', title: 'Name of the list', maxLength: 32 },
                    need: 'the name of the list, e.g. "Baumarkt" (at most 32 characters)',
                  },
                }),
          },
          words,
        )
        if ('stop' in first) return first.stop
        name = text(first.answers.name) ?? name
        if (listNameProblems(name).length) return inputError(listNameProblems(name).join(' '))
        camp ??= pickedCamp(first.answers.camp, camps)
        if (!camp || !name) return textResult(words.cancelled)

        const campIri = ctx.hal.iris.toIri(`/camps/${camp.id}`)
        const { items } = await ctx.hal.getCollection<MaterialList>('/material_lists', {
          camp: campIri,
        })
        if (items.some((l) => normalize(l.name ?? '') === normalize(name!))) {
          return inputError(`The camp already has a list called ${JSON.stringify(name)}.`)
        }
        const names = items.map((l) => l.name).filter(Boolean)
        const summary = [
          `Camp: ${campLabel(camp)}`,
          '',
          `List: ${name}`,
          ...(names.length ? [`Existing lists: ${names.join(', ')}`] : []),
        ].join('\n')
        const stop = await confirmWrite(server, summary, 'Add the list', confirm, words)
        if (stop) return stop

        await ctx.client.post<MaterialList>('/material_lists', {
          body: { camp: campIri, name },
          camp: camp.id,
        })
        return dataResult('Material list added.', {
          camp: campLabel(camp),
          list: name,
          lists: [...names, name],
        })
      }),
  )

  server.registerTool(
    'update_material_list',
    {
      title: 'Rename a material list',
      description:
        'Rename a material list of a camp, e.g. "Baumarkt" to "Einkauf". Use it when the user ' +
        'wants another name for an existing list; do not use it to add a list. The list is ' +
        'given by its name. Call it right away: it asks the user for the camp, the list and ' +
        'the new name when missing, so do not ask in the chat beforehand. Pass only what the ' +
        'user said. Nothing is changed until the user has confirmed the summary shown.',
      inputSchema: {
        camp: z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"'),
        list: z.string().optional().describe('Current name of the list'),
        newName: z.string().optional().describe('New name, at most 32 characters'),
        confirm: z
          .boolean()
          .optional()
          .describe('Set to true only after the user has agreed to the summary shown'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ camp: campQuery, list: listQuery, newName, confirm }) =>
      runTool(ctx, async () => {
        const words = { cancelled: 'Cancelled. Nothing was changed.', notYet: 'Not changed yet.' }
        let name = text(newName)
        if (listNameProblems(name).length) return inputError(listNameProblems(name).join(' '))

        const camps = await loadCamps(ctx, await ctx.client.currentUserIri())
        if (camps.length === 0) return textResult('You have no camps to change.')
        let camp = text(campQuery) ? resolveCamp(text(campQuery)!, camps) : undefined
        const first = await fillIn(
          server,
          camp ? campLabel(camp) : 'Which camp?',
          camp ? {} : { camp: campNeed(camps) },
          words,
        )
        if ('stop' in first) return first.stop
        camp ??= pickedCamp(first.answers.camp, camps)
        if (!camp) return textResult(words.cancelled)

        const campIri = ctx.hal.iris.toIri(`/camps/${camp.id}`)
        const lists = (
          await ctx.hal.getCollection<MaterialList>('/material_lists', { camp: campIri })
        ).items.filter((l) => l.name)
        if (lists.length === 0) return textResult('This camp has no material lists.')
        let list = text(listQuery) ? resolveList(text(listQuery)!, lists) : undefined

        const options = lists.map((l) => l.name ?? '')
        const second = await fillIn(
          server,
          campLabel(camp),
          {
            ...(list ? {} : { list: choice('Material list', options, 'which material list') }),
            ...(name
              ? {}
              : {
                  newName: {
                    question: { type: 'string', title: 'New name', maxLength: 32 },
                    need: 'the new name (at most 32 characters)',
                  },
                }),
          },
          words,
        )
        if ('stop' in second) return second.stop
        list ??= lists[options.indexOf(String(second.answers.list))]
        name = text(second.answers.newName) ?? name
        if (listNameProblems(name).length) return inputError(listNameProblems(name).join(' '))
        if (!list || !name) return textResult(words.cancelled)

        if (list.name === name) {
          return textResult('The list already has this name. Nothing was changed.')
        }
        if (lists.some((l) => l !== list && normalize(l.name ?? '') === normalize(name!))) {
          return inputError(`The camp already has a list called ${JSON.stringify(name)}.`)
        }
        const summary = [`Camp: ${campLabel(camp)}`, '', `Name: ${list.name} → ${name}`].join('\n')
        const stop = await confirmWrite(server, summary, 'Save the name', confirm, words)
        if (stop) return stop

        await ctx.client.patch(`/material_lists/${list.id}`, { body: { name }, camp: camp.id })
        return dataResult('Material list renamed.', { camp: campLabel(camp), list: name })
      }),
  )
}
