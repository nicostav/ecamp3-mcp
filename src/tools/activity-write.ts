import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { LookupError } from '../client/errors.js'
import type { Activity, Category, Period, ProgressLabel } from '../client/types.js'
import { activityView, buildActivities, loadCampDataFor } from './activities.js'
import { categoryLabel, resolveCategory } from './categories.js'
import { loadCamps } from './camps.js'
import { campNeed, choice, confirmWrite, fillIn, pickedCamp, text, type Need } from './flow.js'
import { periodFor, pickActivity } from './programme.js'
import { campLabel, resolveCamp } from './resolve.js'
import { resolveState } from './states.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'
import {
  entryTime,
  minutesBetween,
  momentOf,
  parseEnd,
  parseMoment,
  showMoment,
  type Moment,
} from './times.js'

const TIME_HINT = 'e.g. 12.07.2027 09:30'
const timeNeed = (title: string, hint: string): Need => ({
  question: { type: 'string', title, description: hint },
  need: `${title.toLowerCase()}, e.g. "2027-07-12T09:30"`,
})

/** Pure: how a time slot is shown: `12.07.2027 09:30 – 11:00 (90 min)`. */
export function describeSlot(start: Moment, end: Moment): string {
  const to = end.date === start.date ? end.time : showMoment(end)
  return `${showMoment(start)} – ${to} (${minutesBetween(start, end)} min)`
}

/** Pure: what is wrong with the given slot, in plain words. */
export function slotProblems(start: string | undefined, end: string | undefined): string[] {
  const out: string[] = []
  const from = start ? parseMoment(start) : undefined
  if (start && !from)
    out.push(`${JSON.stringify(start)} is not a date and time. Use e.g. 12.07.2027 09:30.`)
  if (end && from && !parseEnd(end, from)) {
    out.push(`${JSON.stringify(end)} is not a time. Use e.g. 11:00 or 12.07.2027 11:00.`)
  }
  const to = from && end ? parseEnd(end, from) : undefined
  if (from && to && minutesBetween(from, to) <= 0) out.push('The end must be after the start.')
  return out
}

const entryWord = (e: { start: string; end: string }): string =>
  describeSlot(momentOf(e.start), momentOf(e.end))

const annotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
const campField = z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"')
const confirmField = z
  .boolean()
  .optional()
  .describe('Set to true only after the user has agreed to the summary shown')

export function registerActivityWriteTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'create_activity',
    {
      title: 'Create an activity',
      description:
        'Create an activity (a block of the programme) in an existing camp: a title, a ' +
        'category and a time slot. Use it when the user wants to add something to the ' +
        'programme; do not use it to change an existing activity. Call it right away: it asks ' +
        'the user for the camp and for every detail that is missing, so do not ask in the ' +
        'chat beforehand. Pass only what the user has said. The content of the activity is ' +
        'taken over from its category. Nothing is created until the user has confirmed the ' +
        'summary shown.',
      inputSchema: {
        camp: campField,
        title: z.string().optional().describe('Title, at most 32 characters, e.g. "Geländespiel"'),
        category: z.string().optional().describe('Name or short name of a category, e.g. "LS"'),
        start: z.string().optional().describe('Start day and time, e.g. "2027-07-12T09:30"'),
        end: z
          .string()
          .optional()
          .describe('End time on the same day ("11:00") or day and time ("2027-07-12T11:00")'),
        location: z.string().optional().describe('Place, at most 64 characters. Not asked.'),
        state: z.string().optional().describe('Name of an activity state. Not asked.'),
        confirm: confirmField,
      },
      annotations: { ...annotations, idempotentHint: false },
    },
    ({ camp: campQuery, category: categoryQuery, state: stateQuery, confirm, ...input }) =>
      runTool(ctx, async () => {
        let title = text(input.title)
        let start = text(input.start)
        let end = text(input.end)
        const location = text(input.location)
        const check = (): string[] => [
          ...(title && title.length > 32 ? ['The title is at most 32 characters.'] : []),
          ...(location && location.length > 64 ? ['The location is at most 64 characters.'] : []),
          ...slotProblems(start, end),
        ]
        if (check().length) return inputError(check().join(' '))

        const me = await ctx.client.currentUserIri()
        const camps = await loadCamps(ctx, me)
        if (camps.length === 0) return textResult('You have no camps to add an activity to.')
        let camp = text(campQuery) ? resolveCamp(text(campQuery)!, camps) : undefined
        const words = { cancelled: 'Cancelled. Nothing was created.', notYet: 'Not created yet.' }

        // The first form: camp and the plain details. The category needs the camp's categories.
        const needs: Record<string, Need> = {
          ...(camp ? {} : { camp: campNeed(camps) }),
          ...(title
            ? {}
            : {
                title: {
                  question: { type: 'string', title: 'Title', maxLength: 32 },
                  need: 'the title',
                },
              }),
          ...(start ? {} : { start: timeNeed('Start', TIME_HINT) }),
          ...(end ? {} : { end: timeNeed('End', 'Time, e.g. 11:00 (same day) or ' + TIME_HINT) }),
        }
        const first = await fillIn(
          server,
          camp ? campLabel(camp) : 'Which camp, and which activity?',
          needs,
          words,
        )
        if ('stop' in first) return first.stop
        title = text(first.answers.title) ?? title
        start = text(first.answers.start) ?? start
        end = text(first.answers.end) ?? end
        if (check().length) return inputError(check().join(' '))
        camp ??= pickedCamp(first.answers.camp, camps)
        if (!camp || !title || !start || !end) return textResult(words.cancelled)

        const data = await loadCampDataFor(ctx, camp, me)
        if (data.categories.length === 0) {
          return textResult('This camp has no categories yet. Add a category first.')
        }
        let category: Category | undefined = text(categoryQuery)
          ? resolveCategory(text(categoryQuery)!, data.categories)
          : undefined
        if (!category) {
          const options = data.categories.map(categoryLabel)
          const second = await fillIn(
            server,
            campLabel(camp),
            { category: choice('Category', options, 'which category') },
            words,
          )
          if ('stop' in second) return second.stop
          category = data.categories[options.indexOf(String(second.answers.category))]
        }
        if (!category) return textResult(words.cancelled)

        const from = parseMoment(start)!
        const to = parseEnd(end, from)!
        const periods = await ctx.hal.getCollection<Period>('/periods', { camp: data.campIri })
        const period = periodFor(periods.items, from)
        if (!period) {
          return inputError(
            `${showMoment(from)} is not in a period of this camp. Periods: ${camp.periods
              .map((p) => `${p.start} to ${p.end}`)
              .join(', ')}.`,
          )
        }
        let state: ProgressLabel | undefined
        if (text(stateQuery)) {
          const states = await ctx.hal.getCollection<ProgressLabel>('/activity_progress_labels', {
            camp: data.campIri,
          })
          state = resolveState(text(stateQuery)!, states.items)
        }

        const summary = [
          `Camp: ${campLabel(camp)}`,
          '',
          `Title: ${title}`,
          `Category: ${categoryLabel(category)}`,
          `Time: ${describeSlot(from, to)}`,
          ...(location ? [`Location: ${location}`] : []),
          ...(state ? [`State: ${state.title}`] : []),
        ].join('\n')
        const stop = await confirmWrite(server, summary, 'Create the activity', confirm, words)
        if (stop) return stop

        const { body } = await ctx.client.post<Activity>('/activities', {
          body: {
            title,
            location: location ?? '',
            category: ctx.hal.iris.toIri(`/categories/${category.id}`),
            ...(state
              ? { progressLabel: ctx.hal.iris.toIri(`/activity_progress_labels/${state.id}`) }
              : {}),
            scheduleEntries: [
              {
                period: ctx.hal.iris.toIri(`/periods/${period.id}`),
                start: entryTime(from),
                end: entryTime(to),
              },
            ],
          },
          camp: camp.id,
        })
        const [created] = buildActivities([body], data.categories, [])
        return dataResult('Activity created.', {
          camp: campLabel(camp),
          activity: created ? activityView(created) : title,
        })
      }),
  )

  server.registerTool(
    'update_activity',
    {
      title: 'Change an activity',
      description:
        'Change the title, location, category or state of an existing activity. Use it when ' +
        'the user wants to rename an activity, give it a place, put it in another category or ' +
        'set its progress; do not use it to change its times or content. Call it right away: ' +
        'it asks the user for the camp and the activity when missing. Pass only what the user ' +
        'said. When the user names something to change but gives no new value, list it in ' +
        'askFor: the user is then asked in a form. An empty location clears it. Nothing is ' +
        'changed until the user has confirmed the changes shown.',
      inputSchema: {
        camp: campField,
        activity: z.string().optional().describe('Title of the activity'),
        title: z.string().optional().describe('New title, at most 32 characters'),
        location: z
          .string()
          .optional()
          .describe('New location, at most 64 characters; "" clears it'),
        category: z.string().optional().describe('Name or short name of the new category'),
        state: z.string().optional().describe('Name of the new activity state'),
        askFor: z
          .array(z.enum(['title', 'location', 'category', 'state']))
          .optional()
          .describe('Details the user wants to change but gave no new value for'),
        confirm: confirmField,
      },
      annotations: { ...annotations, idempotentHint: true },
    },
    ({ camp: campQuery, activity: activityQuery, askFor, confirm, ...input }) =>
      runTool(ctx, async () => {
        const words = { cancelled: 'Cancelled. Nothing was changed.', notYet: 'Not changed yet.' }
        let title = text(input.title)
        let location = typeof input.location === 'string' ? input.location.trim() : undefined
        let categoryQuery = text(input.category)
        let stateQuery = text(input.state)
        const check = (): string[] => [
          ...(title && title.length > 32 ? ['The title is at most 32 characters.'] : []),
          ...(location && location.length > 64 ? ['The location is at most 64 characters.'] : []),
        ]
        if (check().length) return inputError(check().join(' '))

        const wanted = new Set(askFor ?? [])
        if (title) wanted.delete('title')
        if (location !== undefined) wanted.delete('location')
        if (categoryQuery) wanted.delete('category')
        if (stateQuery) wanted.delete('state')
        const extra: Record<string, Need> = {
          ...(wanted.has('title')
            ? {
                title: {
                  question: { type: 'string', title: 'New title', maxLength: 32 },
                  need: 'the new title',
                },
              }
            : {}),
          ...(wanted.has('location')
            ? {
                location: {
                  question: { type: 'string', title: 'New location', maxLength: 64 },
                  need: 'the new location',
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
        const { camp, data, activity, answers } = picked
        title = text(answers.title) ?? title
        location = typeof answers.location === 'string' ? answers.location.trim() : location
        if (check().length) return inputError(check().join(' '))

        // Category and state are choices from the camp's own lists.
        const states =
          wanted.has('state') || stateQuery
            ? (
                await ctx.hal.getCollection<ProgressLabel>('/activity_progress_labels', {
                  camp: data.campIri,
                })
              ).items.sort((a, b) => a.position - b.position)
            : []
        const lists: Record<string, Need> = {
          ...(wanted.has('category')
            ? {
                category: choice(
                  'New category',
                  data.categories.map(categoryLabel),
                  'the new category',
                ),
              }
            : {}),
          ...(wanted.has('state')
            ? {
                state: choice(
                  'New state',
                  states.map((s) => s.title),
                  'the new state',
                ),
              }
            : {}),
        }
        const more = await fillIn(server, `${campLabel(camp)}: ${activity.title}`, lists, words)
        if ('stop' in more) return more.stop
        categoryQuery = text(more.answers.category) ?? categoryQuery
        stateQuery = text(more.answers.state) ?? stateQuery
        const category = categoryQuery
          ? resolveCategory(
              categoryQuery.replace(/ \([^)]*\)$/, '') || categoryQuery,
              data.categories,
            )
          : undefined
        const state = stateQuery ? resolveState(stateQuery, states) : undefined

        const changes: string[] = []
        const diff = (label: string, before: string, after: string): void => {
          if (before !== after)
            changes.push(`${label}: ${before || '(empty)'} → ${after || '(empty)'}`)
        }
        if (title !== undefined) diff('Title', activity.title, title)
        if (location !== undefined) diff('Location', activity.location, location)
        if (category) {
          diff(
            'Category',
            activity.category ? `${activity.category.name} (${activity.category.short})` : '',
            categoryLabel(category),
          )
        }
        if (state) diff('State', activity.progress ?? '', state.title)
        if (changes.length === 0) {
          return textResult(
            title === undefined && location === undefined && !category && !state
              ? 'Nothing to change was given. Ask the user what they want to change.'
              : 'The activity already has these values. Nothing was changed.',
          )
        }

        const summary = [
          `Camp: ${campLabel(camp)}`,
          `Activity: ${activity.title}`,
          '',
          ...changes,
        ].join('\n')
        const stop = await confirmWrite(server, summary, 'Save the changes', confirm, words)
        if (stop) return stop

        const { body } = await ctx.client.patch<Activity>(`/activities/${activity.id}`, {
          body: {
            ...(title !== undefined && title !== activity.title ? { title } : {}),
            ...(location !== undefined && location !== activity.location ? { location } : {}),
            ...(category ? { category: ctx.hal.iris.toIri(`/categories/${category.id}`) } : {}),
            ...(state
              ? { progressLabel: ctx.hal.iris.toIri(`/activity_progress_labels/${state.id}`) }
              : {}),
          },
          camp: camp.id,
        })
        const [changed] = buildActivities([body], data.categories, [])
        return dataResult('Activity changed.', {
          camp: campLabel(camp),
          activity: changed ? activityView(changed) : activity.title,
        })
      }),
  )

  server.registerTool(
    'schedule_activity',
    {
      title: 'Schedule an activity',
      description:
        'Give an existing activity another time slot, or move one of its time slots. Use it ' +
        'when the user wants an activity to also take place at another time, or wants to move ' +
        'it; do not use it to create an activity. Call it right away: it asks the user for the ' +
        'camp, the activity, whether to add or move, and the new time when missing. Pass only ' +
        'what the user said. Nothing is changed until the user has confirmed the summary shown.',
      inputSchema: {
        camp: campField,
        activity: z.string().optional().describe('Title of the activity'),
        mode: z
          .enum(['add', 'move'])
          .optional()
          .describe('add: another time slot, move: change an existing one'),
        from: z
          .string()
          .optional()
          .describe('When moving and the activity has several slots: the start of the one to move'),
        start: z.string().optional().describe('New start day and time, e.g. "2027-07-12T09:30"'),
        end: z
          .string()
          .optional()
          .describe('End time on the same day ("11:00") or day and time ("2027-07-12T11:00")'),
        confirm: confirmField,
      },
      annotations: { ...annotations, idempotentHint: false },
    },
    ({
      camp: campQuery,
      activity: activityQuery,
      mode: modeInput,
      from: fromQuery,
      confirm,
      ...input
    }) =>
      runTool(ctx, async () => {
        const words = {
          cancelled: 'Cancelled. Nothing was scheduled.',
          notYet: 'Not scheduled yet.',
        }
        let start = text(input.start)
        let end = text(input.end)
        let mode = modeInput
        if (slotProblems(start, end).length) return inputError(slotProblems(start, end).join(' '))

        const extra: Record<string, Need> = {
          ...(mode
            ? {}
            : {
                mode: choice(
                  'What to do',
                  ['Add another time slot', 'Move an existing time slot'],
                  'add another slot or move one',
                ),
              }),
          ...(start ? {} : { start: timeNeed('Start', TIME_HINT) }),
          ...(end ? {} : { end: timeNeed('End', 'Time, e.g. 11:00 (same day) or ' + TIME_HINT) }),
        }
        const picked = await pickActivity(
          ctx,
          server,
          { camp: campQuery, activity: activityQuery, extra },
          words,
          'You have no camps to schedule in.',
        )
        if ('stop' in picked) return picked.stop
        const { camp, data, activity, answers } = picked
        start = text(answers.start) ?? start
        end = text(answers.end) ?? end
        if (typeof answers.mode === 'string')
          mode = answers.mode.startsWith('Move') ? 'move' : 'add'
        if (slotProblems(start, end).length) return inputError(slotProblems(start, end).join(' '))
        if (!start || !end || !mode) return textResult(words.cancelled)
        const from = parseMoment(start)!
        const to = parseEnd(end, from)!

        // Moving: which slot, when there are several.
        let entry: (typeof activity.schedule)[number] | undefined
        if (mode === 'move') {
          if (activity.schedule.length === 0) {
            return textResult('This activity has no time slot yet. Add one instead.')
          }
          if (text(fromQuery)) {
            const wanted = parseMoment(text(fromQuery)!)
            entry = activity.schedule.find(
              (s) => wanted && s.start === `${wanted.date} ${wanted.time}`,
            )
            if (!entry) {
              throw new LookupError(
                `No slot starts at ${JSON.stringify(fromQuery)}. Slots: ${activity.schedule.map((s) => JSON.stringify(entryWord(s))).join(', ')}.`,
              )
            }
          } else if (activity.schedule.length === 1) {
            entry = activity.schedule[0]
          } else {
            const options = activity.schedule.map((s) =>
              entryWord({ start: s.start.replace(' ', 'T'), end: s.end.replace(' ', 'T') }),
            )
            const second = await fillIn(
              server,
              campLabel(camp),
              { slot: choice('Time slot to move', options, 'which time slot to move') },
              words,
            )
            if ('stop' in second) return second.stop
            entry = activity.schedule[options.indexOf(String(second.answers.slot))]
          }
          if (!entry) return textResult(words.cancelled)
        }

        const periods = await ctx.hal.getCollection<Period>('/periods', { camp: data.campIri })
        const period = periodFor(periods.items, from)
        if (!period) {
          return inputError(`${showMoment(from)} is not in a period of this camp.`)
        }

        const slot = describeSlot(from, to)
        const summary = [
          `Camp: ${campLabel(camp)}`,
          `Activity: ${activity.title}`,
          '',
          ...(entry
            ? [
                `Time: ${describeSlot(momentOf(entry.start.replace(' ', 'T')), momentOf(entry.end.replace(' ', 'T')))} → ${slot}`,
              ]
            : [`New time slot: ${slot}`]),
        ].join('\n')
        const stop = await confirmWrite(
          server,
          summary,
          entry ? 'Move the time slot' : 'Add the time slot',
          confirm,
          words,
        )
        if (stop) return stop

        const body = {
          period: ctx.hal.iris.toIri(`/periods/${period.id}`),
          start: entryTime(from),
          end: entryTime(to),
        }
        if (entry) {
          await ctx.client.patch(`/schedule_entries/${entry.id}`, { body, camp: camp.id })
        } else {
          await ctx.client.post('/schedule_entries', {
            body: { ...body, activity: ctx.hal.iris.toIri(`/activities/${activity.id}`) },
            camp: camp.id,
          })
        }
        return dataResult(entry ? 'Time slot moved.' : 'Time slot added.', {
          camp: campLabel(camp),
          activity: activity.title,
          slot,
        })
      }),
  )
}
