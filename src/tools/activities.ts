import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { LookupError } from '../client/errors.js'
import { embeddedMany, embeddedOne, iriId, linkHref } from '../client/hal.js'
import type {
  Activity,
  ActivityResponsible,
  Category,
  CampCollaboration,
  Comment,
  ContentNode,
  Day,
  MaterialItem,
  MaterialList,
  ProgressLabel,
  ScheduleEntry,
  User,
} from '../client/types.js'
import { campLabel, resolveActivity, resolveCamp } from './resolve.js'
import { loadCamps, roleName, rolesByCamp, type CampInfo } from './camps.js'
import { loadChecklistGroups } from './checklists.js'
import { buildComments } from './comments.js'
import { renderContent } from './content.js'
import { dataResult, runTool, type ToolContext } from './result.js'

export interface ActivityInfo {
  /** Internal ID; never shown. */
  id: string
  title: string
  location: string
  category: { short: string; name: string } | null
  progress: string | null
  schedule: { id: string; number: string; start: string; end: string; minutes: number }[]
  responsible: string[]
  /** Internal: the responsibility entries behind `responsible`, to remove one. */
  responsibleEntries: { id: string; name: string }[]
  /** IRI of the root content node; internal. */
  root: string | undefined
  /** IRI of the activity; internal. */
  iri: string | undefined
}

// eCamp stores the wall-clock time of a schedule entry as if it were UTC and its own interface
// shows it unchanged (`dayjs.utc`); the times are therefore shown as written, never converted.
const clock = (iso: string): string => iso.slice(0, 16).replace('T', ' ')
const minutesBetween = (start: string, end: string): number =>
  Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 60000))

/** Pure: compact activities with category, progress, times and the names of the responsibles. */
export function buildActivities(
  activities: readonly Activity[],
  categories: readonly Category[],
  collaborations: readonly CampCollaboration[],
): ActivityInfo[] {
  const categoryById = new Map(categories.map((c) => [c.id, c]))
  const nameById = new Map(
    collaborations.map((c) => [
      c.id,
      embeddedOne<User>(c, 'user')?.displayName ?? '(invited, no account yet)',
    ]),
  )
  return activities
    .map((activity): ActivityInfo => {
      const category = categoryById.get(iriId(linkHref(activity, 'category') ?? ''))
      return {
        id: activity.id,
        title: activity.title,
        location: activity.location,
        category: category ? { short: category.short, name: category.name } : null,
        progress: embeddedOne<ProgressLabel>(activity, 'progressLabel')?.title ?? null,
        schedule: embeddedMany<ScheduleEntry>(activity, 'scheduleEntries')
          .map((e) => ({
            id: e.id,
            number: e.number,
            start: clock(e.start),
            end: clock(e.end),
            minutes: minutesBetween(e.start, e.end),
          }))
          .sort((a, b) => a.start.localeCompare(b.start)),
        responsibleEntries: embeddedMany<ActivityResponsible>(
          activity,
          'activityResponsibles',
        ).flatMap((r) => {
          const name = nameById.get(iriId(linkHref(r, 'campCollaboration') ?? ''))
          return name ? [{ id: r.id, name }] : []
        }),
        responsible: [] as string[],
        root: linkHref(activity, 'rootContentNode'),
        iri: linkHref(activity, 'self'),
      }
    })
    .map((a) => ({
      ...a,
      responsible: a.responsibleEntries.map((e) => e.name).sort((x, y) => x.localeCompare(y)),
    }))
    .sort(
      (a, b) =>
        (a.schedule[0]?.start ?? '9999').localeCompare(b.schedule[0]?.start ?? '9999') ||
        a.title.localeCompare(b.title),
    )
}

export interface ActivityFilter {
  category?: string
  /** `YYYY-MM-DD` */
  date?: string
  responsible?: string
}

const lower = (value: string): string => value.trim().toLowerCase()

/** Pure: keep the activities that match all given filters. */
export function filterActivities(
  activities: readonly ActivityInfo[],
  filter: ActivityFilter,
): ActivityInfo[] {
  return activities.filter(
    (a) =>
      (!filter.category ||
        [a.category?.short, a.category?.name].some(
          (n) => n && lower(n) === lower(filter.category!),
        )) &&
      (!filter.date || a.schedule.some((s) => s.start.startsWith(filter.date!))) &&
      (!filter.responsible ||
        a.responsible.some((name) => lower(name).includes(lower(filter.responsible!)))),
  )
}

/** Compact view of one activity for lists (no content). */
export function activityView(a: ActivityInfo) {
  return {
    title: a.title,
    ...(a.category ? { category: `${a.category.short} ${a.category.name}` } : {}),
    ...(a.location ? { location: a.location } : {}),
    ...(a.progress ? { progress: a.progress } : {}),
    schedule: a.schedule.map((s) => ({
      ...(s.number ? { number: s.number } : {}),
      start: s.start,
      end: s.end,
    })),
    ...(a.responsible.length ? { responsible: a.responsible } : {}),
  }
}

/** Pure: per category and progress label counts and scheduled hours. */
export function summarizeProgram(
  activities: readonly ActivityInfo[],
  categories: readonly Category[],
) {
  const hours = (minutes: number) => Math.round((minutes / 60) * 10) / 10
  const minutesOf = (a: ActivityInfo) => a.schedule.reduce((sum, s) => sum + s.minutes, 0)

  const byCategory = categories
    .map((c) => {
      const own = activities.filter((a) => a.category?.short === c.short)
      return {
        category: `${c.short} ${c.name}`,
        activities: own.length,
        hours: hours(own.reduce((sum, a) => sum + minutesOf(a), 0)),
      }
    })
    .filter((c) => c.activities > 0)

  const progress: Record<string, number> = {}
  for (const a of activities) {
    const label = a.progress ?? '(no progress label)'
    progress[label] = (progress[label] ?? 0) + 1
  }
  return {
    activities: activities.length,
    withoutSchedule: activities.filter((a) => a.schedule.length === 0).length,
    byCategory,
    progress,
  }
}

export const daysBetween = (start: string, end: string): number =>
  Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1

export interface CampData {
  camp: CampInfo
  campIri: string
  categories: Category[]
  activities: ActivityInfo[]
  /** Display names of the established members (also those without any activity). */
  members: string[]
  /** Display name per camp collaboration ID. */
  names: Map<string, string>
  role: string | undefined
}

/** Resolve the camp by name, then load its categories, collaborations and activities (3 requests). */
async function loadCampData(ctx: ToolContext, query: string): Promise<CampData> {
  const me = await ctx.client.currentUserIri()
  return loadCampDataFor(ctx, resolveCamp(query, await loadCamps(ctx, me)), me)
}

/** Load categories, collaborations and activities of an already resolved camp (3 requests). */
export async function loadCampDataFor(
  ctx: ToolContext,
  camp: CampInfo,
  me: string,
): Promise<CampData> {
  const campIri = ctx.hal.iris.toIri(`/camps/${camp.id}`)
  const [activities, categories, collaborations] = await Promise.all([
    ctx.hal.getCollection<Activity>('/activities', { camp: campIri }),
    ctx.hal.getCollection<Category>('/categories', { camp: campIri }),
    ctx.hal.getCollection<CampCollaboration>('/camp_collaborations', { camp: campIri }),
  ])
  return {
    camp,
    campIri,
    categories: categories.items,
    activities: buildActivities(activities.items, categories.items, collaborations.items),
    names: new Map(
      collaborations.items.flatMap((c) => {
        const name = embeddedOne<User>(c, 'user')?.displayName
        return name ? [[c.id, name] as const] : []
      }),
    ),
    members: collaborations.items
      .filter((c) => c.status === 'established')
      .map((c) => embeddedOne<User>(c, 'user')?.displayName)
      .filter((name): name is string => Boolean(name)),
    role: rolesByCamp(collaborations.items, me).get(camp.id),
  }
}

const campField = z.string().min(1).describe('Name or title of the camp, e.g. "Sola 2025"')
const readOnly = { readOnlyHint: true, openWorldHint: true }

export function registerActivityTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_camp_overview',
    {
      title: 'Overview of a camp',
      description:
        'Summary of one camp: motto, periods with number of days, number of members, days without ' +
        'a responsible person, number of material items, the categories with number of ' +
        'activities and scheduled hours, and how many activities have which progress label. ' +
        'The camp is given by its name or title, e.g. "Sola 2025".',
      inputSchema: { camp: campField },
      annotations: readOnly,
    },
    ({ camp: query }) =>
      runTool(ctx, async () => {
        const { camp, campIri, categories, activities, members, role } = await loadCampData(
          ctx,
          query,
        )
        const [days, material] = await Promise.all([
          ctx.hal.getCollection<Day>('/days', { 'period.camp': campIri }),
          ctx.hal.getCollection<MaterialItem>('/material_items', { camp: campIri }),
        ])
        const withoutResponsible = days.items.filter(
          (d) => embeddedMany(d, 'dayResponsibles').length === 0,
        )
        return dataResult('Camp overview.', {
          name: campLabel(camp),
          title: camp.title,
          ...(camp.motto ? { motto: camp.motto } : {}),
          ...(role ? { yourRole: roleName(role) } : {}),
          periods: camp.periods.map((p) => ({
            ...(p.description ? { description: p.description } : {}),
            start: p.start,
            end: p.end,
            days: daysBetween(p.start, p.end),
          })),
          members: members.length,
          daysWithoutResponsible: withoutResponsible.length,
          materialItems: material.items.length,
          categories: categories.map((c) => `${c.short} ${c.name}`),
          ...summarizeProgram(activities, categories),
        })
      }),
  )

  server.registerTool(
    'list_activities',
    {
      title: 'Activities of a camp',
      description:
        'List the activities (blocks) of one camp with category, location, progress label, times ' +
        'and responsible people, sorted by time. Optional filters: category (short name like "LS" ' +
        'or full name), date (YYYY-MM-DD) and responsible (part of a name). Does not return the ' +
        'content of the activities.',
      inputSchema: {
        camp: campField,
        category: z.string().optional().describe('Category short name or name, e.g. "LS"'),
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe('Only activities on this day, e.g. "2027-07-12"'),
        responsible: z
          .string()
          .optional()
          .describe('Only activities this person is responsible for (part of a name)'),
      },
      annotations: readOnly,
    },
    ({ camp: query, ...filter }) =>
      runTool(ctx, async () => {
        const { activities, categories } = await loadCampData(ctx, query)
        if (
          filter.category &&
          !categories.some((c) =>
            [c.short, c.name].some((n) => lower(n) === lower(filter.category as string)),
          )
        ) {
          throw new LookupError(
            `No category ${JSON.stringify(filter.category)}. Categories: ${categories
              .map((c) => JSON.stringify(`${c.short} ${c.name}`))
              .join(', ')}.`,
          )
        }
        const found = filterActivities(activities, filter)
        return dataResult(
          `${found.length} of ${activities.length} activities.`,
          found.map(activityView),
        )
      }),
  )

  server.registerTool(
    'get_activity',
    {
      title: 'Details of an activity',
      description:
        'Everything about one activity: category, location, progress label, times, responsible ' +
        'people and its content (texts, storyboard, material) as Markdown. The activity is given ' +
        'by its title within a camp, e.g. camp "Sola 2025", activity "Geländespiel".',
      inputSchema: {
        camp: campField,
        activity: z.string().min(1).describe('Title of the activity'),
      },
      annotations: readOnly,
    },
    ({ camp: query, activity: title }) =>
      runTool(ctx, async () => {
        const { campIri, activities, names } = await loadCampData(ctx, query)
        const activity = resolveActivity(title, activities)

        const nodes = activity.root
          ? await ctx.hal.getCollection<ContentNode>('/content_nodes', { root: activity.root })
          : { items: [] as ContentNode[] }
        // Material list names are only needed when the activity has material.
        const hasMaterial = nodes.items.some((n) => embeddedMany(n, 'materialItems').length > 0)
        const lists = hasMaterial
          ? await ctx.hal.getCollection<MaterialList>('/material_lists', { camp: campIri })
          : { items: [] as MaterialList[] }
        const listNames = new Map(
          lists.items.flatMap((l) =>
            l.name ? [[linkHref(l, 'self') ?? '', l.name] as const] : [],
          ),
        )
        const checklists = await loadChecklistGroups(ctx, campIri, nodes.items)
        const content = renderContent(nodes.items, listNames, checklists)
        const comments = activity.iri
          ? await ctx.hal.getCollection<Comment>('/comments', { activity: activity.iri })
          : { items: [] as Comment[] }
        const thread = buildComments(comments.items, names)

        return dataResult('Activity.', {
          ...activityView(activity),
          content: content.markdown || '(no content)',
          ...(content.notShown.length ? { contentNotShown: content.notShown } : {}),
          ...(thread.length ? { comments: thread } : {}),
        })
      }),
  )
}
