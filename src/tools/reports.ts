import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { CONFLICT_CHECKS, findConflicts } from '../reports/conflicts.js'
import { CHECKS, findIncomplete } from '../reports/incomplete.js'
import { materialSummary } from '../reports/material.js'
import { checklistCoverage } from '../reports/checklists.js'
import { dayResponsibles } from '../reports/days.js'
import { dailySchedule } from '../reports/schedule.js'
import { searchActivities, type SearchEntry } from '../reports/search.js'
import { programStats } from '../reports/program.js'
import { responsibilityReport } from '../reports/responsibility.js'
import { linkHref } from '../client/hal.js'
import { LookupError } from '../client/errors.js'
import { embeddedOne } from '../client/hal.js'
import type {
  CampCollaboration,
  Checklist,
  ChecklistItem,
  ContentNode,
  Day,
  MaterialItem,
  MaterialList,
  User,
} from '../client/types.js'
import { loadCampDataFor } from './activities.js'
import { loadChecklistGroups } from './checklists.js'
import { renderContent } from './content.js'
import { loadCamps } from './camps.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, runTool, type ToolContext } from './result.js'

/** Group content nodes by their root and render each activity's content. */
function contentByRoot(
  nodes: readonly ContentNode[],
  checklists?: Parameters<typeof renderContent>[2],
): Map<string, ReturnType<typeof renderContent>> {
  const byRoot = new Map<string, ContentNode[]>()
  for (const node of nodes) {
    const root = linkHref(node, 'root') ?? linkHref(node, 'self') ?? ''
    byRoot.set(root, [...(byRoot.get(root) ?? []), node])
  }
  return new Map(
    [...byRoot].map(([root, group]) => [root, renderContent(group, undefined, checklists)]),
  )
}

const readOnly = { readOnlyHint: true, openWorldHint: true }
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export function registerReportTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'program_stats',
    {
      title: 'Programme time statistics',
      description:
        'Programme time in hours per category and per day, with the share of each category. ' +
        'Give a camp by name, or leave it out to compare all your camps. Optional from/to ' +
        '(YYYY-MM-DD) limit the days. Time slots count for the day they start on; activities ' +
        'without a time slot are only counted separately.',
      inputSchema: {
        camp: z
          .string()
          .min(1)
          .optional()
          .describe('Name or title of the camp, e.g. "Sola 2025". Leave out for all your camps'),
        from: date.optional().describe('First day, e.g. "2027-07-12"'),
        to: date.optional().describe('Last day, e.g. "2027-07-18"'),
      },
      annotations: readOnly,
    },
    ({ camp: query, from, to }) =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const all = await loadCamps(ctx, me)
        const camps = query ? [resolveCamp(query, all)] : all
        const reports = []
        for (const camp of camps) {
          const { activities } = await loadCampDataFor(ctx, camp, me)
          reports.push({ camp: campLabel(camp), ...programStats(activities, { from, to }) })
        }
        return dataResult(
          reports.length === 1
            ? 'Programme statistics.'
            : `Programme statistics of ${reports.length} camps.`,
          reports.length === 1 ? reports[0] : reports,
        )
      }),
  )

  server.registerTool(
    'responsibility_report',
    {
      title: 'Responsibilities per person',
      description:
        'For one camp: how many activities and how many programme hours each person is ' +
        'responsible for, split by category, with the activities listed. Also shows members ' +
        'without any activity and the activities that nobody is responsible for. Optional ' +
        '"person" (part of a name) limits the report to matching people. The hours of an ' +
        'activity count in full for each of its responsible people.',
      inputSchema: {
        camp: z.string().min(1).describe('Name or title of the camp, e.g. "Sola 2025"'),
        person: z.string().min(1).optional().describe('Part of a name, e.g. "Anna"'),
      },
      annotations: readOnly,
    },
    ({ camp: query, person }) =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const camp = resolveCamp(query, await loadCamps(ctx, me))
        const { activities, members } = await loadCampDataFor(ctx, camp, me)
        const report = responsibilityReport(activities, members, person)
        return dataResult(`Responsibilities of ${report.people.length} people.`, {
          camp: campLabel(camp),
          ...report,
        })
      }),
  )

  server.registerTool(
    'find_incomplete_activities',
    {
      title: 'Activities that are not finished',
      description:
        'Finds unfinished or incomplete activities, i.e. those that still miss something: no ' +
        'responsible person, no time slot or no content. Use it to see what is still open or ' +
        'needs work, instead of reading the whole activity list. Give a camp by name, or leave it out to check all your camps. Optional ' +
        '"checks" limits what is looked for, optional "progress" keeps only activities with ' +
        'that progress label (or "none" for activities without one).',
      inputSchema: {
        camp: z
          .string()
          .min(1)
          .optional()
          .describe('Name or title of the camp, e.g. "Sola 2025". Leave out for all your camps'),
        checks: z
          .array(z.enum(CHECKS))
          .optional()
          .describe(
            'What to look for: "no responsible", "no time slot", "no content". Default: all',
          ),
        progress: z
          .string()
          .min(1)
          .optional()
          .describe('Only activities with this progress label, e.g. "Draft", or "none"'),
      },
      annotations: readOnly,
    },
    ({ camp: query, checks, progress }) =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const all = await loadCamps(ctx, me)
        const camps = query ? [resolveCamp(query, all)] : all
        const reports = []
        for (const camp of camps) {
          const { activities, campIri } = await loadCampDataFor(ctx, camp, me)
          const hasContent = new Map<string, boolean>()
          // The content check needs the content of all activities; skip the request if not asked.
          if (!checks?.length || checks.includes('no content')) {
            const nodes = await ctx.hal.getCollection<ContentNode>('/content_nodes', {
              camp: campIri,
            })
            for (const [root, rendered] of contentByRoot(nodes.items)) {
              hasContent.set(root, rendered.markdown !== '' || rendered.notShown.length > 0)
            }
            // An activity without any node has no content either.
            for (const a of activities) {
              if (a.root && !hasContent.has(a.root)) hasContent.set(a.root, false)
            }
          }
          reports.push({
            camp: campLabel(camp),
            checked: activities.length,
            incomplete: findIncomplete(activities, hasContent, { checks, progress }),
          })
        }
        const total = reports.reduce((sum, r) => sum + r.incomplete.length, 0)
        return dataResult(
          `${total} incomplete activities in ${reports.length} camp${reports.length === 1 ? '' : 's'}.`,
          reports.length === 1 ? reports[0] : reports,
        )
      }),
  )

  server.registerTool(
    'material_summary',
    {
      title: 'Material needed for a camp',
      description:
        'The material of one camp, added up per article and unit: total quantity, the material ' +
        'lists it belongs to (e.g. shopping lists) and the activities that need it. Optional ' +
        '"list" limits it to one material list, e.g. "Coop". Quantities of different units are ' +
        'not added together; entries without a quantity are counted separately.',
      inputSchema: {
        camp: z.string().min(1).describe('Name or title of the camp, e.g. "Sola 2025"'),
        list: z.string().min(1).optional().describe('Name of a material list, e.g. "Coop"'),
      },
      annotations: readOnly,
    },
    ({ camp: query, list }) =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const camp = resolveCamp(query, await loadCamps(ctx, me))
        const { activities, campIri } = await loadCampDataFor(ctx, camp, me)
        const [items, lists, nodes] = await Promise.all([
          ctx.hal.getCollection<MaterialItem>('/material_items', { camp: campIri }),
          ctx.hal.getCollection<MaterialList>('/material_lists', { camp: campIri }),
          ctx.hal.getCollection<ContentNode>('/content_nodes', { camp: campIri }),
        ])
        const listNames = new Map(
          lists.items.flatMap((l) =>
            l.name ? [[linkHref(l, 'self') ?? '', l.name] as const] : [],
          ),
        )
        if (
          list &&
          ![...listNames.values()].some((n) => n.trim().toLowerCase() === list.trim().toLowerCase())
        ) {
          throw new LookupError(
            `No material list ${JSON.stringify(list)}. Lists: ${[...listNames.values()]
              .sort((a, b) => a.localeCompare(b))
              .map((n) => JSON.stringify(n))
              .join(', ')}.`,
          )
        }
        const titleByRoot = new Map(
          activities.flatMap((a) => (a.root ? [[a.root, a.title] as const] : [])),
        )
        const activityByNode = new Map(
          nodes.items.flatMap((n) => {
            const title = titleByRoot.get(linkHref(n, 'root') ?? '')
            return title ? [[linkHref(n, 'self') ?? '', title] as const] : []
          }),
        )
        const summary = materialSummary(items.items, listNames, activityByNode, list)
        return dataResult(`${summary.rows.length} articles from ${summary.entries} entries.`, {
          camp: campLabel(camp),
          ...summary,
        })
      }),
  )

  server.registerTool(
    'get_schedule',
    {
      title: 'Programme as a timeline',
      description:
        'The programme of one camp as a timeline: for each day the time slots in order with ' +
        'time, title, category, location and responsible people. Optional "date" (YYYY-MM-DD) ' +
        'shows one day only. Activities with several time slots appear once per slot. Does not ' +
        'return the content of the activities.',
      inputSchema: {
        camp: z.string().min(1).describe('Name or title of the camp, e.g. "Sola 2025"'),
        date: date.optional().describe('Only this day, e.g. "2027-07-12"'),
      },
      annotations: readOnly,
    },
    ({ camp: query, date: day }) =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const camp = resolveCamp(query, await loadCamps(ctx, me))
        const { activities } = await loadCampDataFor(ctx, camp, me)
        const days = dailySchedule(activities, day)
        const slots = days.reduce((sum, d) => sum + d.slots.length, 0)
        return dataResult(
          slots
            ? `${slots} time slots on ${days.length} day${days.length === 1 ? '' : 's'}.`
            : 'No time slots found.',
          { camp: campLabel(camp), days },
        )
      }),
  )

  server.registerTool(
    'find_conflicts',
    {
      title: 'Scheduling conflicts',
      description:
        'Finds scheduling problems in a camp: a person responsible for two activities at the ' +
        'same time, a location used by two activities at the same time, and time slots outside ' +
        'the camp periods. Activities that merely run in parallel are fine and not reported. ' +
        'Give a camp by name, or leave it out to check all your camps. Optional "checks" limits ' +
        'what is looked for.',
      inputSchema: {
        camp: z
          .string()
          .min(1)
          .optional()
          .describe('Name or title of the camp, e.g. "Sola 2025". Leave out for all your camps'),
        checks: z
          .array(z.enum(CONFLICT_CHECKS))
          .optional()
          .describe(
            'What to look for: "person double-booked", "location double-booked", "outside period". Default: all',
          ),
      },
      annotations: readOnly,
    },
    ({ camp: query, checks }) =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const all = await loadCamps(ctx, me)
        const camps = query ? [resolveCamp(query, all)] : all
        const reports = []
        for (const camp of camps) {
          const { activities } = await loadCampDataFor(ctx, camp, me)
          const conflicts = findConflicts(
            activities,
            camp.periods,
            checks?.length ? checks : undefined,
          )
          reports.push({
            camp: campLabel(camp),
            conflicts: conflicts.length,
            // Keep the result small; the count above is the full number.
            list: conflicts.slice(0, 100),
          })
        }
        const total = reports.reduce((sum, r) => sum + r.conflicts, 0)
        return dataResult(
          `${total} conflicts in ${reports.length} camp${reports.length === 1 ? '' : 's'}.`,
          reports.length === 1 ? reports[0] : reports,
        )
      }),
  )

  server.registerTool(
    'get_day_responsibles',
    {
      title: 'Responsible people per day',
      description:
        'Who is responsible for which day of a camp (day responsibles, not activities), with ' +
        'the days that have nobody responsible. Optional "date" (YYYY-MM-DD) shows one day, ' +
        'optional "person" (part of a name) shows only the days of that person.',
      inputSchema: {
        camp: z.string().min(1).describe('Name or title of the camp, e.g. "Sola 2025"'),
        date: date.optional().describe('Only this day, e.g. "2027-07-12"'),
        person: z.string().min(1).optional().describe('Part of a name, e.g. "Anna"'),
      },
      annotations: readOnly,
    },
    ({ camp: query, date: day, person }) =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const camp = resolveCamp(query, await loadCamps(ctx, me))
        const campIri = ctx.hal.iris.toIri(`/camps/${camp.id}`)
        const [days, collaborations] = await Promise.all([
          ctx.hal.getCollection<Day>('/days', { 'period.camp': campIri }),
          ctx.hal.getCollection<CampCollaboration>('/camp_collaborations', { camp: campIri }),
        ])
        const names = new Map(
          collaborations.items.map((c) => [
            c.id,
            embeddedOne<User>(c, 'user')?.displayName ?? '(invited, no account yet)',
          ]),
        )
        const result = dayResponsibles(days.items, names, { date: day, person })
        return dataResult(`${result.days.length} days.`, { camp: campLabel(camp), ...result })
      }),
  )

  server.registerTool(
    'search_activities',
    {
      title: 'Search activities',
      description:
        'Free-text search over the titles, locations and content (texts, storyboards, material) ' +
        'of activities, to find programme from this or earlier camps, e.g. "night game" or ' +
        '"water". All words must occur; put a phrase in quotes. Give a camp by name, or leave ' +
        'it out to search all your camps. Returns the matching activities with a short snippet; ' +
        'ask for the full content of one activity separately.',
      inputSchema: {
        query: z
          .string()
          .min(1)
          .describe('Words to search for, e.g. "nachtgelände" or "water game"'),
        camp: z
          .string()
          .min(1)
          .optional()
          .describe('Name or title of the camp, e.g. "Sola 2025". Leave out to search all camps'),
      },
      annotations: readOnly,
    },
    ({ query, camp: campQuery }) =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const all = await loadCamps(ctx, me)
        const camps = campQuery ? [resolveCamp(campQuery, all)] : all
        const entries: SearchEntry[] = []
        for (const camp of camps) {
          const { activities, campIri } = await loadCampDataFor(ctx, camp, me)
          const nodes = await ctx.hal.getCollection<ContentNode>('/content_nodes', {
            camp: campIri,
          })
          const content = contentByRoot(
            nodes.items,
            await loadChecklistGroups(ctx, campIri, nodes.items),
          )
          for (const activity of activities) {
            entries.push({
              camp: campLabel(camp),
              activity,
              content: (activity.root && content.get(activity.root)?.markdown) || '',
            })
          }
        }
        const { total, hits } = searchActivities(entries, query)
        return dataResult(
          total
            ? `${total} matching activities${total > hits.length ? `, the first ${hits.length} are shown` : ''}.`
            : 'No matching activities.',
          hits,
        )
      }),
  )

  server.registerTool(
    'get_checklist_coverage',
    {
      title: 'Checklist coverage',
      description:
        'Which items of the camp checklists (e.g. training goals) are covered by which ' +
        'activities, and which items no activity covers yet. Optional "checklist" (part of its ' +
        'name) limits the report to one checklist.',
      inputSchema: {
        camp: z.string().min(1).describe('Name or title of the camp, e.g. "Sola 2025"'),
        checklist: z.string().min(1).optional().describe('Part of a checklist name, e.g. "Ziele"'),
      },
      annotations: readOnly,
    },
    ({ camp: query, checklist }) =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const camp = resolveCamp(query, await loadCamps(ctx, me))
        const { activities, campIri } = await loadCampDataFor(ctx, camp, me)
        const [lists, items, nodes] = await Promise.all([
          ctx.hal.getCollection<Checklist>('/checklists', { camp: campIri }),
          ctx.hal.getCollection<ChecklistItem>('/checklist_items', { 'checklist.camp': campIri }),
          ctx.hal.getCollection<ContentNode>('/content_nodes', { camp: campIri }),
        ])
        const result = checklistCoverage(
          lists.items,
          items.items,
          nodes.items,
          activities,
          checklist,
        )
        const open = result.reduce((n, c) => n + c.notCovered.length, 0)
        return dataResult(
          result.length
            ? `${result.length} checklists, ${open} items not covered.`
            : 'No matching checklists.',
          { camp: campLabel(camp), checklists: result },
        )
      }),
  )
}
