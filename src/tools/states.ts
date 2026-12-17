import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { LookupError } from '../client/errors.js'
import type { ProgressLabel } from '../client/types.js'
import { ask, type Question } from './ask.js'
import type { Config } from '../config.js'
import { needsConfirmation } from './flow.js'
import { loadCamps } from './camps.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'

const normalize = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ')
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

/** Pure: the state a user means, by its name or part of it. */
export function resolveState<T extends Pick<ProgressLabel, 'title'>>(
  query: string,
  states: readonly T[],
): T {
  const wanted = normalize(query)
  const list = states.map((s) => JSON.stringify(s.title)).join(', ')
  const pick = (matches: T[]): T | undefined => {
    if (matches.length > 1) {
      throw new LookupError(
        `${JSON.stringify(query)} matches several states: ${list}. Ask which one is meant.`,
      )
    }
    return matches[0]
  }
  const hit =
    pick(states.filter((s) => normalize(s.title) === wanted)) ??
    pick(states.filter((s) => normalize(s.title).includes(wanted)))
  if (!hit) throw new LookupError(`No state matches ${JSON.stringify(query)}. States: ${list}.`)
  return hit
}

/** Pure: what is wrong with a state name, in plain words. */
export const titleProblems = (title: string | undefined): string[] =>
  title !== undefined && title.length > 32 ? ['The name is at most 32 characters.'] : []

const confirmation = async (
  server: McpServer,
  config: Config,
  summary: string,
  button: string,
  confirm: boolean | undefined,
  nothing: string,
): Promise<string | undefined> => {
  if (!needsConfirmation(config)) return undefined
  const reply = await ask(server, summary, { confirm: { type: 'boolean', title: button } })
  if (reply) {
    return !reply.accepted || reply.answers.confirm !== true ? nothing : undefined
  }
  return confirm === true
    ? undefined
    : `Not done yet.\n${summary}\nShow this to the user. If they agree, repeat the request with confirm set to true.`
}

export function registerStateTools(server: McpServer, ctx: ToolContext): void {
  const camp = z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"')
  const confirmField = z
    .boolean()
    .optional()
    .describe('Set to true only after the user has agreed to the summary shown')

  server.registerTool(
    'add_activity_state',
    {
      title: 'Add an activity state to a camp',
      description:
        'Add an activity state (the progress of an activity, such as "In planning" or "Ready") ' +
        'to an existing camp. It is added after the existing states. Use it when the user wants ' +
        'a new state for activities; do not use it to rename one. Call it right away: it asks ' +
        'the user for the camp and the name when missing, so do not ask in the chat beforehand. ' +
        'Pass only what the user has said.',
      inputSchema: {
        camp,
        stateName: z.string().optional().describe('Name of the state, at most 32 characters'),
        confirm: confirmField,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    ({ camp: campQuery, stateName, confirm }) =>
      runTool(ctx, async () => {
        let title = text(stateName)
        const wrong = titleProblems(title)
        if (wrong.length) return inputError(wrong.join(' '))

        const camps = await loadCamps(ctx, await ctx.client.currentUserIri())
        if (camps.length === 0) return textResult('You have no camps to add a state to.')
        const labels = camps.map(campLabel)
        let found = text(campQuery) ? resolveCamp(text(campQuery)!, camps) : undefined

        if (!found || !title) {
          const questions: Record<string, Question> = {
            ...(found ? {} : { camp: { type: 'string', title: 'Camp', enum: labels } }),
            ...(title
              ? {}
              : { stateName: { type: 'string', title: 'Name of the state', maxLength: 32 } }),
          }
          const reply = await ask(
            server,
            found ? campLabel(found) : 'Which camp, and which state?',
            questions,
            Object.keys(questions),
          )
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was added.')
          if (!reply) {
            const needs = [
              ...(found ? [] : [`which camp: ${labels.map((l) => JSON.stringify(l)).join(', ')}`]),
              ...(title ? [] : ['the name of the state, e.g. "Ready" (at most 32 characters)']),
            ]
            return textResult(
              `Not added yet. Ask the user for: ${needs.join('; ')}. Then repeat the request with all details.`,
            )
          }
          title = text(reply.answers.stateName) ?? title
          const again = titleProblems(title)
          if (again.length) return inputError(again.join(' '))
          const picked = reply.answers.camp
          if (!found && typeof picked === 'string') found = resolveCamp(picked, camps)
        }
        if (!found || !title) return textResult('Not added: some details are still missing.')

        const { items } = await ctx.hal.getCollection<ProgressLabel>('/activity_progress_labels', {
          camp: ctx.hal.iris.toIri(`/camps/${found.id}`),
        })
        if (items.some((s) => normalize(s.title) === normalize(title!))) {
          return inputError(`The camp already has a state called ${JSON.stringify(title)}.`)
        }
        const position = items.reduce((max, s) => Math.max(max, s.position + 1), 0)

        const summary = [
          `Camp: ${campLabel(found)}`,
          '',
          `State: ${title}`,
          ...(items.length
            ? [`Existing states: ${items.map((s) => s.title).join(', ')}`]
            : ['The camp has no states yet.']),
        ].join('\n')
        const stop = await confirmation(
          server,
          ctx.config,
          summary,
          'Add the state',
          confirm,
          'Cancelled. Nothing was added.',
        )
        if (stop) return textResult(stop.replace('Not done yet.', 'Not added yet.'))

        const { body } = await ctx.client.post<ProgressLabel>('/activity_progress_labels', {
          body: { camp: ctx.hal.iris.toIri(`/camps/${found.id}`), title, position },
          camp: found.id,
        })
        return dataResult('State added.', {
          camp: campLabel(found),
          state: body.title,
          statesInCamp: items.length + 1,
        })
      }),
  )

  server.registerTool(
    'update_activity_state',
    {
      title: 'Rename an activity state',
      description:
        'Rename an existing activity state (the progress of an activity, such as "In planning") ' +
        'of a camp. Use it when the user wants to change the name of a state; do not use it to ' +
        'add one. Call it right away: it asks the user for the camp, the state and the new ' +
        'name when missing, so do not ask in the chat beforehand. Pass only what the user ' +
        'said.',
      inputSchema: {
        camp,
        state: z.string().optional().describe('Current name of the state, e.g. "In planning"'),
        newName: z.string().optional().describe('New name, at most 32 characters'),
        confirm: confirmField,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ camp: campQuery, state: stateQuery, newName, confirm }) =>
      runTool(ctx, async () => {
        let name = text(newName)
        const wrong = titleProblems(name)
        if (wrong.length) return inputError(wrong.join(' '))

        const camps = await loadCamps(ctx, await ctx.client.currentUserIri())
        if (camps.length === 0) return textResult('You have no camps to change.')
        const labels = camps.map(campLabel)
        let found = text(campQuery) ? resolveCamp(text(campQuery)!, camps) : undefined

        if (!found) {
          const reply = await ask(
            server,
            'Which camp?',
            { camp: { type: 'string', title: 'Camp', enum: labels } },
            ['camp'],
          )
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was changed.')
          const picked = reply?.accepted ? reply.answers.camp : undefined
          if (typeof picked !== 'string') {
            return textResult(
              `Not changed yet. Ask the user which camp: ${labels.map((l) => JSON.stringify(l)).join(', ')}.`,
            )
          }
          found = resolveCamp(picked, camps)
        }

        const { items } = await ctx.hal.getCollection<ProgressLabel>('/activity_progress_labels', {
          camp: ctx.hal.iris.toIri(`/camps/${found.id}`),
        })
        if (items.length === 0) return textResult('This camp has no states.')
        items.sort((a, b) => a.position - b.position)
        let state = text(stateQuery) ? resolveState(text(stateQuery)!, items) : undefined

        // The state and the new name are asked together.
        if (!state || !name) {
          const options = items.map((s) => s.title)
          const questions: Record<string, Question> = {
            ...(state ? {} : { state: { type: 'string', title: 'State', enum: options } }),
            ...(name ? {} : { newName: { type: 'string', title: 'New name', maxLength: 32 } }),
          }
          const reply = await ask(server, campLabel(found), questions, Object.keys(questions))
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was changed.')
          if (!reply) {
            const needs = [
              ...(state
                ? []
                : [`which state: ${options.map((o) => JSON.stringify(o)).join(', ')}`]),
              ...(name ? [] : ['the new name (at most 32 characters)']),
            ]
            return textResult(
              `Not changed yet. Ask the user for: ${needs.join('; ')}. Then repeat the request with all details.`,
            )
          }
          name = text(reply.answers.newName) ?? name
          const again = titleProblems(name)
          if (again.length) return inputError(again.join(' '))
          const picked = reply.answers.state
          if (!state && typeof picked === 'string') state = items[options.indexOf(picked)]
        }
        if (!state || !name) return textResult('Cancelled. Nothing was changed.')
        if (state.title === name) {
          return textResult('The state already has this name. Nothing was changed.')
        }
        if (items.some((s) => s.id !== state.id && normalize(s.title) === normalize(name))) {
          return inputError(`The camp already has a state called ${JSON.stringify(name)}.`)
        }

        const summary = [`Camp: ${campLabel(found)}`, '', `Name: ${state.title} → ${name}`].join(
          '\n',
        )
        const stop = await confirmation(
          server,
          ctx.config,
          summary,
          'Save the change',
          confirm,
          'Cancelled. Nothing was changed.',
        )
        if (stop) return textResult(stop.replace('Not done yet.', 'Not changed yet.'))

        const { body } = await ctx.client.patch<ProgressLabel>(
          `/activity_progress_labels/${state.id}`,
          { body: { title: name }, camp: found.id },
        )
        return dataResult('State renamed.', { camp: campLabel(found), state: body.title })
      }),
  )
}
