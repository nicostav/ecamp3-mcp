import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { MaterialList } from '../client/types.js'
import { loadCamps } from './camps.js'
import { campNeed, confirmWrite, fillIn, normalize, pickedCamp, text } from './flow.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'

/** Pure: what is wrong with a list name, in plain words. */
export const listNameProblems = (name: string | undefined): string[] =>
  name !== undefined && name.length > 32 ? ['The name is at most 32 characters.'] : []

export function registerMaterialListTools(server: McpServer, ctx: ToolContext): void {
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
}
