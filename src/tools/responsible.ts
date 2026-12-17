import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { ActivityResponsible } from '../client/types.js'
import { confirmWrite, choice, fillIn, text } from './flow.js'
import { loadMembers, memberLabel, resolveMember } from './members.js'
import { isMe, loadCurrentUser } from './me.js'
import { pickActivity } from './programme.js'
import { campLabel } from './resolve.js'
import { dataResult, runTool, textResult, type ToolContext } from './result.js'

export function registerResponsibleTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'assign_responsible',
    {
      title: 'Make someone responsible for an activity',
      description:
        'Make a member of the camp responsible for an activity, in addition to those who ' +
        'already are. Use it when the user wants to give an activity to a person or add a ' +
        'person to it. The person is given by name or e-mail address; "me" means the user themselves. Call it right away: it ' +
        'asks the user for the camp, the activity and the person when missing, so do not ask ' +
        'in the chat beforehand. Pass only what the user said.',
      inputSchema: {
        camp: z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"'),
        activity: z.string().optional().describe('Title of the activity'),
        person: z
          .string()
          .optional()
          .describe('Name or e-mail address of the camp member, or "me"'),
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
    ({ camp: campQuery, activity: activityQuery, person, confirm }) =>
      runTool(ctx, async () => {
        const words = {
          cancelled: 'Cancelled. Nothing was changed.',
          notYet: 'Not changed yet.',
        }
        const picked = await pickActivity(
          ctx,
          server,
          { camp: campQuery, activity: activityQuery },
          words,
          'You have no camps to change.',
        )
        if ('stop' in picked) return picked.stop
        const { camp, activity } = picked

        const members = (await loadMembers(ctx, camp.id)).filter((m) => m.status === 'established')
        if (members.length === 0) return textResult('This camp has no members.')
        const who = text(person)
        let member = who
          ? resolveMember(isMe(who) ? (await loadCurrentUser(ctx)).name : who, members)
          : undefined
        if (!member) {
          const options = members.map(memberLabel)
          const more = await fillIn(
            server,
            `${campLabel(camp)}: ${activity.title}`,
            { person: choice('Person', options, 'which person') },
            words,
          )
          if ('stop' in more) return more.stop
          member = members[options.indexOf(String(more.answers.person))]
        }
        if (!member) return textResult(words.cancelled)

        if (activity.responsible.includes(member.name)) {
          return textResult(
            `${memberLabel(member)} is already responsible for this activity. Nothing was changed.`,
          )
        }
        const summary = [
          `Camp: ${campLabel(camp)}`,
          `Activity: ${activity.title}`,
          '',
          `Add responsible: ${memberLabel(member)}`,
          ...(activity.responsible.length
            ? [`Already responsible: ${activity.responsible.join(', ')}`]
            : []),
        ].join('\n')
        const stop = await confirmWrite(
          server,
          ctx.config,
          summary,
          'Make responsible',
          confirm,
          words,
        )
        if (stop) return stop

        await ctx.client.post<ActivityResponsible>('/activity_responsibles', {
          body: {
            activity: ctx.hal.iris.toIri(`/activities/${activity.id}`),
            campCollaboration: ctx.hal.iris.toIri(`/camp_collaborations/${member.id}`),
          },
          camp: camp.id,
        })
        return dataResult('Responsible added.', {
          camp: campLabel(camp),
          activity: activity.title,
          responsible: [...activity.responsible, member.name].sort((a, b) => a.localeCompare(b)),
        })
      }),
  )

  server.registerTool(
    'remove_responsible',
    {
      title: 'Remove someone as responsible for an activity',
      description:
        'Take a person off the responsible people of an activity. Use it when the user wants ' +
        "an activity no longer to be anyone's task, or to hand it from one person to another " +
        '(remove one, then add the other). The person is given by name; "me" means the user ' +
        'themselves. Call it right away: it asks the user for the camp, the activity and the ' +
        'person when missing, so do not ask in the chat beforehand. Pass only what the user ' +
        'said. Nothing is changed until the user has confirmed the summary shown.',
      inputSchema: {
        camp: z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"'),
        activity: z.string().optional().describe('Title of the activity'),
        person: z.string().optional().describe('Name of the person to remove, or "me"'),
        confirm: z
          .boolean()
          .optional()
          .describe('Set to true only after the user has agreed to the summary shown'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ camp: campQuery, activity: activityQuery, person, confirm }) =>
      runTool(ctx, async () => {
        const words = {
          cancelled: 'Cancelled. Nothing was changed.',
          notYet: 'Not changed yet.',
        }
        const picked = await pickActivity(
          ctx,
          server,
          { camp: campQuery, activity: activityQuery },
          words,
          'You have no camps to change.',
        )
        if ('stop' in picked) return picked.stop
        const { camp, activity } = picked
        if (activity.responsibleEntries.length === 0) {
          return textResult('Nobody is responsible for this activity. Nothing was changed.')
        }

        const entries = activity.responsibleEntries
        const who = text(person)
        let entry = who
          ? resolveMember(isMe(who) ? (await loadCurrentUser(ctx)).name : who, entries)
          : undefined
        if (!entry) {
          const options = entries.map((e) => e.name)
          const more = await fillIn(
            server,
            `${campLabel(camp)}: ${activity.title}`,
            { person: choice('Person', options, 'which person') },
            words,
          )
          if ('stop' in more) return more.stop
          entry = entries[options.indexOf(String(more.answers.person))]
        }
        if (!entry) return textResult(words.cancelled)

        const summary = [
          `Camp: ${campLabel(camp)}`,
          `Activity: ${activity.title}`,
          '',
          `Remove responsible: ${entry.name}`,
        ].join('\n')
        const stop = await confirmWrite(
          server,
          ctx.config,
          summary,
          'Remove the person',
          confirm,
          words,
          true,
        )
        if (stop) return stop

        await ctx.client.delete(`/activity_responsibles/${entry.id}`, { camp: camp.id })
        return dataResult('Responsible removed.', {
          camp: campLabel(camp),
          activity: activity.title,
          responsible: activity.responsible.filter((n) => n !== entry.name),
        })
      }),
  )
}
