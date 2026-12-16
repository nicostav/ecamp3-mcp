import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { embeddedOne, iriId, linkHref } from '../client/hal.js'
import type { Camp, CampCollaboration, Category, Period, Profile, User } from '../client/types.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, runTool, type ToolContext } from './result.js'

/** A camp with its periods. The ID is internal: it never appears in tool input or output. */
export interface CampInfo {
  id: string
  title: string
  shortTitle: string | null
  motto: string | null
  periods: { description: string | null; start: string; end: string }[]
}

/** Pure: group periods by camp, sort them, skip prototype (template) camps. */
export function groupCamps(camps: readonly Camp[], periods: readonly Period[]): CampInfo[] {
  const periodsByCamp = new Map<string, Period[]>()
  for (const period of periods) {
    const campId = iriId(linkHref(period, 'camp') ?? '')
    periodsByCamp.set(campId, [...(periodsByCamp.get(campId) ?? []), period])
  }
  return camps
    .filter((camp) => !camp.isPrototype)
    .map((camp) => ({
      id: camp.id,
      title: camp.title,
      shortTitle: camp.shortTitle,
      motto: camp.motto,
      periods: (periodsByCamp.get(camp.id) ?? [])
        .map((p) => ({ description: p.description, start: p.start, end: p.end }))
        .sort((a, b) => a.start.localeCompare(b.start)),
    }))
}

/** Pure: my role per camp ID, from my established collaborations. */
export function rolesByCamp(
  collaborations: readonly CampCollaboration[],
  userIri: string,
): Map<string, string> {
  const roles = new Map<string, string>()
  for (const collaboration of collaborations) {
    if (linkHref(collaboration, 'user') !== userIri) continue
    if (collaboration.status !== 'established') continue
    roles.set(iriId(linkHref(collaboration, 'camp') ?? ''), collaboration.role)
  }
  return roles
}

/** Compact view for the model: no IDs, no empty fields. */
export function campView(camp: CampInfo, role: string | null) {
  return {
    name: camp.shortTitle ?? camp.title,
    title: camp.title,
    ...(camp.motto ? { motto: camp.motto } : {}),
    ...(role ? { yourRole: roleName(role) } : {}),
    periods: camp.periods.map((p) => ({
      ...(p.description ? { description: p.description } : {}),
      start: p.start,
      end: p.end,
    })),
  }
}

const ROLE_ORDER = ['manager', 'member', 'guest']

/** eCamp's own word for the API role `manager` is "Administration". */
const roleKey = (role: string): string => (role === 'administrator' ? 'manager' : role)

export const roleName = (role: string): string => (role === 'manager' ? 'administrator' : role)

export interface MemberView {
  name: string
  role: string
  status: string
  email?: string
}

/** Pure: e-mail address per user IRI, from the profiles of a camp. */
export function emailsByUser(profiles: readonly Profile[]): Map<string, string> {
  const emails = new Map<string, string>()
  for (const profile of profiles) {
    const user = linkHref(profile, 'user')
    if (user && profile.email) emails.set(user, profile.email)
  }
  return emails
}

/** Pure: managers first, then members and guests, each sorted by name. */
export function memberViews(
  collaborations: readonly CampCollaboration[],
  emails: ReadonlyMap<string, string> = new Map(),
): MemberView[] {
  return collaborations
    .map((c) => {
      // Invitations to people without an account have no user yet; they only have the invite e-mail.
      const email = emails.get(linkHref(c, 'user') ?? '') ?? c.inviteEmail ?? undefined
      return {
        name: embeddedOne<User>(c, 'user')?.displayName ?? '(invited, no account yet)',
        role: roleName(c.role),
        status: c.status,
        ...(email ? { email } : {}),
      }
    })
    .sort(
      (a, b) =>
        ROLE_ORDER.indexOf(roleKey(a.role)) - ROLE_ORDER.indexOf(roleKey(b.role)) ||
        a.name.localeCompare(b.name),
    )
}

/** The user's own camps (2 requests). */
export async function loadCamps(ctx: ToolContext, me: string): Promise<CampInfo[]> {
  const [camps, periods] = await Promise.all([
    ctx.hal.getCollection<Camp>('/camps', { campCollaborator: me }),
    ctx.hal.getCollection<Period>('/periods', { campCollaborator: me }),
  ])
  return groupCamps(camps.items, periods.items)
}

export function registerCampTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'list_camps',
    {
      title: 'List my camps',
      description:
        "List the user's eCamp camps with name, title, motto, their role (guest, member or " +
        'administrator) and the periods with start and end dates.',
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const camps = await loadCamps(ctx, me)
        if (camps.length === 0) return dataResult('You have no camps.', [])

        const collaborations = await ctx.hal.getCollection<CampCollaboration>(
          '/camp_collaborations',
          { camp: camps.map((c) => ctx.hal.iris.toIri(`/camps/${c.id}`)) },
        )
        const roles = rolesByCamp(collaborations.items, me)
        return dataResult(
          `${camps.length} camp(s).`,
          camps.map((c) => campView(c, roles.get(c.id) ?? null)),
        )
      }),
  )

  server.registerTool(
    'list_camp_templates',
    {
      title: 'List camp templates',
      description:
        'List the templates a new camp can start from, each with the categories it sets. ' +
        'Use it to tell the user which templates exist.',
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      runTool(ctx, async () => {
        const prototypes = await ctx.hal.getCollection<Camp>('/camps', { isPrototype: true })
        if (prototypes.items.length === 0) return dataResult('There are no templates.', [])
        const categories = await ctx.hal.getCollection<Category>('/categories', {
          camp: prototypes.items.map((c) => ctx.hal.iris.toIri(`/camps/${c.id}`)),
        })
        return dataResult(
          `${prototypes.items.length} template(s).`,
          prototypes.items.map((t) => ({
            name: t.title,
            ...(t.motto ? { motto: t.motto } : {}),
            categories: categories.items
              .filter((c) => iriId(linkHref(c, 'camp') ?? '') === t.id)
              .map((c) => `${c.short} ${c.name}`),
          })),
        )
      }),
  )

  server.registerTool(
    'get_camp_members',
    {
      title: 'Members of a camp',
      description:
        'List the people in one camp with their e-mail address, role (administrator, member or guest) and status. ' +
        'The camp is given by its name or title, e.g. "Sola 2025".',
      inputSchema: {
        camp: z.string().min(1).describe('Name or title of the camp, e.g. "Sola 2025"'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ camp: query }) =>
      runTool(ctx, async () => {
        const me = await ctx.client.currentUserIri()
        const camp = resolveCamp(query, await loadCamps(ctx, me))
        const campIri = ctx.hal.iris.toIri(`/camps/${camp.id}`)
        const [collaborations, profiles] = await Promise.all([
          ctx.hal.getCollection<CampCollaboration>('/camp_collaborations', { camp: campIri }),
          ctx.hal.getCollection<Profile>('/profiles', { 'user.collaborations.camp': campIri }),
        ])
        const members = memberViews(collaborations.items, emailsByUser(profiles.items))
        return dataResult(`${members.length} member(s).`, {
          camp: campLabel(camp),
          members,
        })
      }),
  )
}
