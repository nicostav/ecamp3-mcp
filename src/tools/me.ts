import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { linkHref } from '../client/hal.js'
import type { Profile, User } from '../client/types.js'
import { dataResult, runTool, type ToolContext } from './result.js'

export interface CurrentUser {
  name: string
  email?: string
}

/** The logged-in user: display name and, when eCamp shares it, the e-mail address. */
export async function loadCurrentUser(ctx: ToolContext): Promise<CurrentUser> {
  const user = await ctx.hal.getResource<User>(await ctx.client.currentUserIri())
  const profileHref = linkHref(user, 'profile')
  const profile = profileHref ? await ctx.hal.getResource<Profile>(profileHref) : undefined
  return { name: user.displayName, ...(profile?.email ? { email: profile.email } : {}) }
}

/** Pure: whether the user means themselves ("me", "myself", "ich", "mich"). */
export const isMe = (value: string): boolean =>
  ['me', 'myself', 'i', 'ich', 'mich', 'mir', 'moi'].includes(value.trim().toLowerCase())

export function registerMeTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_current_user',
    {
      title: 'Who am I',
      description:
        'The name and e-mail address of the user who is logged in to eCamp. Use it when the ' +
        'user speaks of themselves ("me", "my tasks", "my activities") and you need their name, ' +
        'for example to list the activities they are responsible for. Never ask the user for ' +
        'their name; look it up here.',
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () =>
      runTool(ctx, async () => {
        const me = await loadCurrentUser(ctx)
        return dataResult(`You are ${me.name}.`, me)
      }),
  )
}
