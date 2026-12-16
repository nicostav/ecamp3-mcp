import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { iriId, linkHref } from '../client/hal.js'
import type { Camp, CampCollaboration, Period } from '../client/types.js'
import { dataResult, runTool, type ToolContext } from './result.js'

export interface CampSummary {
  id: string
  title: string
  shortTitle: string | null
  motto: string | null
  /** Your role in the camp, or null if it could not be determined. */
  role: string | null
  periods: { id: string; description: string | null; start: string; end: string }[]
}

/** Pure mapping from API resources to the compact tool output. */
export function summarizeCamps(
  camps: readonly Camp[],
  periods: readonly Period[],
  collaborations: readonly CampCollaboration[],
  userIri: string,
): CampSummary[] {
  const periodsByCamp = new Map<string, Period[]>()
  for (const period of periods) {
    const campId = iriId(linkHref(period, 'camp') ?? '')
    periodsByCamp.set(campId, [...(periodsByCamp.get(campId) ?? []), period])
  }

  const roleByCamp = new Map<string, string>()
  for (const collaboration of collaborations) {
    if (linkHref(collaboration, 'user') !== userIri) continue
    if (collaboration.status !== 'established') continue
    roleByCamp.set(iriId(linkHref(collaboration, 'camp') ?? ''), collaboration.role)
  }

  return camps
    .filter((camp) => !camp.isPrototype)
    .map((camp) => ({
      id: camp.id,
      title: camp.title,
      shortTitle: camp.shortTitle,
      motto: camp.motto,
      role: roleByCamp.get(camp.id) ?? null,
      periods: (periodsByCamp.get(camp.id) ?? [])
        .map((p) => ({ id: p.id, description: p.description, start: p.start, end: p.end }))
        .sort((a, b) => a.start.localeCompare(b.start)),
    }))
}

export function registerCampTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'list_camps',
    {
      title: 'List my camps',
      description:
        'List the eCamp camps the logged-in user collaborates on: ID, title, motto, your role ' +
        '(guest, member or manager) and the periods with start and end dates. Use it first to ' +
        'find the camp ID that other tools need. Does not list prototype (template) camps and ' +
        'does not return activities; use list_activities for those.',
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const camps = await ctx.hal.getCollection<Camp>('/camps', { campCollaborator: me })
        if (camps.items.length === 0) return dataResult('You have no camps.', [])

        const campIris = camps.items.map((c) => ctx.hal.iris.toIri(`/camps/${c.id}`))
        const [periods, collaborations] = await Promise.all([
          ctx.hal.getCollection<Period>('/periods', { campCollaborator: me }),
          ctx.hal.getCollection<CampCollaboration>('/camp_collaborations', { camp: campIris }),
        ])

        const summary = summarizeCamps(camps.items, periods.items, collaborations.items, me)
        return dataResult(`${summary.length} camp(s).`, summary)
      }),
  )
}
