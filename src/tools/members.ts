import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { embeddedOne, linkHref } from '../client/hal.js'
import { LookupError } from '../client/errors.js'
import type { CampCollaboration, Profile, User } from '../client/types.js'
import { ask, type Question } from './ask.js'
import type { Config } from '../config.js'
import { needsConfirmation } from './flow.js'
import { emailsByUser, loadCamps, roleName } from './camps.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, inputError, runTool, textResult, type ToolContext } from './result.js'

const normalize = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ')
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

/** The roles as the user knows them; eCamp's own value for administrators is `manager`. */
export const ROLES = ['guest', 'member', 'administrator'] as const

/** Pure: eCamp's role value for the user's word, or `undefined` if unknown. */
export function toRole(value: string): string | undefined {
  const v = normalize(value)
  if (v === 'manager') return 'manager'
  return (ROLES as readonly string[]).includes(v)
    ? v === 'administrator'
      ? 'manager'
      : v
    : undefined
}

export const isEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

export interface MemberEntry {
  id: string
  name: string
  email?: string
  role: string
  status: string
}

/** Pure: the members of a camp as the user knows them (name, e-mail, role in the user's words). */
export function memberEntries(
  collaborations: readonly CampCollaboration[],
  emails: ReadonlyMap<string, string> = new Map(),
): MemberEntry[] {
  return collaborations
    .filter((c) => c.status !== 'inactive')
    .map((c) => {
      const email = emails.get(linkHref(c, 'user') ?? '') ?? c.inviteEmail ?? undefined
      return {
        id: c.id,
        name: embeddedOne<User>(c, 'user')?.displayName ?? email ?? '(invited)',
        ...(email ? { email } : {}),
        role: roleName(c.role),
        status: c.status,
      }
    })
}

export const memberLabel = (m: Pick<MemberEntry, 'name' | 'email'>): string =>
  m.email && m.email !== m.name ? `${m.name} (${m.email})` : m.name

/** Pure: the member a user means, by name or e-mail address. */
export function resolveMember<T extends Pick<MemberEntry, 'name' | 'email'>>(
  query: string,
  members: readonly T[],
): T {
  const wanted = normalize(query)
  const list = members.map((m) => JSON.stringify(memberLabel(m))).join(', ')
  const pick = (matches: T[]): T | undefined => {
    if (matches.length > 1) {
      throw new LookupError(
        `${JSON.stringify(query)} matches several members: ${list}. Ask which one is meant.`,
      )
    }
    return matches[0]
  }
  const hit =
    pick(
      members.filter((m) => normalize(m.name) === wanted || normalize(m.email ?? '') === wanted),
    ) ??
    pick(
      members.filter(
        (m) => normalize(m.name).includes(wanted) || normalize(m.email ?? '').includes(wanted),
      ),
    )
  if (!hit) throw new LookupError(`No member matches ${JSON.stringify(query)}. Members: ${list}.`)
  return hit
}

export const loadMembers = async (ctx: ToolContext, campId: string): Promise<MemberEntry[]> => {
  const campIri = ctx.hal.iris.toIri(`/camps/${campId}`)
  const [collaborations, profiles] = await Promise.all([
    ctx.hal.getCollection<CampCollaboration>('/camp_collaborations', { camp: campIri }),
    ctx.hal.getCollection<Profile>('/profiles', { 'user.collaborations.camp': campIri }),
  ])
  return memberEntries(collaborations.items, emailsByUser(profiles.items))
}

const confirmed = async (
  server: McpServer,
  config: Config,
  summary: string,
  button: string,
  confirm: boolean | undefined,
  verb: string,
  always = false,
): Promise<string | undefined> => {
  if (!needsConfirmation(config, always)) return undefined
  const reply = await ask(server, summary, { confirm: { type: 'boolean', title: button } })
  if (reply) {
    return !reply.accepted || reply.answers.confirm !== true
      ? `Cancelled. Nothing was ${verb}.`
      : undefined
  }
  return confirm === true
    ? undefined
    : `Not ${verb} yet.\n${summary}\nShow this to the user. If they agree, repeat the request with confirm set to true.`
}

export function registerMemberTools(server: McpServer, ctx: ToolContext): void {
  const camp = z.string().optional().describe('Name or title of the camp, e.g. "Sola 2027"')
  const role = z
    .string()
    .optional()
    .describe(
      'guest (read only), member (can edit the programme) or administrator (manages the camp)',
    )
  const confirmField = z
    .boolean()
    .optional()
    .describe('Set to true only after the user has agreed to the summary shown')
  const annotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true }

  server.registerTool(
    'invite_member',
    {
      title: 'Invite someone to a camp',
      description:
        'Invite a person by e-mail address to an existing camp, with a role: guest (read only), ' +
        'member (can edit the programme) or administrator (manages the camp, members included). ' +
        'The person receives an e-mail invitation. Use it when the user wants to add someone to ' +
        'a camp; do not use it to change the role of someone who is already in. Call it right ' +
        'away: it asks the user for the camp, the e-mail address and the role when missing, so ' +
        'do not ask in the chat beforehand. Pass only what the user has said. Nothing is sent ' +
        'until the user has confirmed the summary shown.',
      inputSchema: {
        camp,
        email: z.string().optional().describe('E-mail address of the person to invite'),
        role,
        confirm: confirmField,
      },
      annotations: { ...annotations, idempotentHint: false },
    },
    ({ camp: campQuery, email: emailInput, role: roleInput, confirm }) =>
      runTool(ctx, async () => {
        let email = text(emailInput)
        let roleWord = text(roleInput)
        const check = (): string[] => [
          ...(email && !isEmail(email)
            ? [`${JSON.stringify(email)} is not an e-mail address.`]
            : []),
          ...(roleWord && !toRole(roleWord)
            ? [`Unknown role ${JSON.stringify(roleWord)}. Use ${ROLES.join(', ')}.`]
            : []),
        ]
        const wrong = check()
        if (wrong.length) return inputError(wrong.join(' '))

        const camps = await loadCamps(ctx, await ctx.client.currentUserIri())
        if (camps.length === 0) return textResult('You have no camps to invite someone to.')
        const labels = camps.map(campLabel)
        let found = text(campQuery) ? resolveCamp(text(campQuery)!, camps) : undefined

        if (!found || !email || !roleWord) {
          const questions: Record<string, Question> = {
            ...(found ? {} : { camp: { type: 'string', title: 'Camp', enum: labels } }),
            ...(email ? {} : { email: { type: 'string', title: 'E-mail address' } }),
            ...(roleWord ? {} : { role: { type: 'string', title: 'Role', enum: [...ROLES] } }),
          }
          const reply = await ask(
            server,
            found ? campLabel(found) : 'Who should be invited to which camp?',
            questions,
            Object.keys(questions),
          )
          if (reply && !reply.accepted) return textResult('Cancelled. Nobody was invited.')
          if (!reply) {
            const needs = [
              ...(found ? [] : [`which camp: ${labels.map((l) => JSON.stringify(l)).join(', ')}`]),
              ...(email ? [] : ['the e-mail address of the person']),
              ...(roleWord ? [] : [`the role: ${ROLES.join(', ')}`]),
            ]
            return textResult(
              `Not invited yet. Ask the user for: ${needs.join('; ')}. Then repeat the request with all details.`,
            )
          }
          email = text(reply.answers.email) ?? email
          roleWord = text(reply.answers.role) ?? roleWord
          const again = check()
          if (again.length) return inputError(again.join(' '))
          const picked = reply.answers.camp
          if (!found && typeof picked === 'string') found = resolveCamp(picked, camps)
        }
        if (!found || !email || !roleWord) return textResult('Not invited: details are missing.')

        const members = await loadMembers(ctx, found.id)
        const known = members.find((m) => normalize(m.email ?? '') === normalize(email!))
        if (known) {
          return inputError(
            `${email} is already in this camp (${known.status === 'invited' ? 'invited' : known.role}).`,
          )
        }

        const summary = [
          `Camp: ${campLabel(found)}`,
          '',
          `E-mail: ${email}`,
          `Role: ${normalize(roleWord) === 'manager' ? 'administrator' : normalize(roleWord)}`,
          '',
          'The person receives an invitation by e-mail.',
        ].join('\n')
        const stop = await confirmed(
          server,
          ctx.config,
          summary,
          'Send the invitation',
          confirm,
          'invited',
          true,
        )
        if (stop) return textResult(stop.replace('Nothing was invited', 'Nobody was invited'))

        const { body } = await ctx.client.post<CampCollaboration>('/camp_collaborations', {
          body: {
            camp: ctx.hal.iris.toIri(`/camps/${found.id}`),
            inviteEmail: email,
            role: toRole(roleWord),
          },
          camp: found.id,
        })
        return dataResult('Invitation sent.', {
          camp: campLabel(found),
          email,
          role: roleName(body.role),
          status: body.status,
        })
      }),
  )

  server.registerTool(
    'update_member_role',
    {
      title: 'Change the role of a camp member',
      description:
        'Change the role of someone who is already in a camp (or invited): guest (read only), ' +
        'member (can edit the programme) or administrator (manages the camp, members included). ' +
        'The member is given by name or e-mail address. Use it when the user wants to give a ' +
        'person more or fewer rights; do not use it to invite someone. Call it right away: it ' +
        'asks the user for the camp, the person and the role when missing, so do not ask in ' +
        'the chat beforehand. Pass only what the user said.',
      inputSchema: {
        camp,
        member: z.string().optional().describe('Name or e-mail address of the member'),
        role,
        confirm: confirmField,
      },
      annotations: { ...annotations, idempotentHint: true },
    },
    ({ camp: campQuery, member: memberQuery, role: roleInput, confirm }) =>
      runTool(ctx, async () => {
        let roleWord = text(roleInput)
        const bad = (): string[] =>
          roleWord && !toRole(roleWord)
            ? [`Unknown role ${JSON.stringify(roleWord)}. Use ${ROLES.join(', ')}.`]
            : []
        if (bad().length) return inputError(bad().join(' '))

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

        const members = await loadMembers(ctx, found.id)
        if (members.length === 0) return textResult('This camp has no members.')
        let member = text(memberQuery) ? resolveMember(text(memberQuery)!, members) : undefined

        if (!member || !roleWord) {
          const options = members.map(memberLabel)
          const questions: Record<string, Question> = {
            ...(member ? {} : { member: { type: 'string', title: 'Person', enum: options } }),
            ...(roleWord ? {} : { role: { type: 'string', title: 'New role', enum: [...ROLES] } }),
          }
          const reply = await ask(server, campLabel(found), questions, Object.keys(questions))
          if (reply && !reply.accepted) return textResult('Cancelled. Nothing was changed.')
          if (!reply) {
            const needs = [
              ...(member
                ? []
                : [`which person: ${options.map((o) => JSON.stringify(o)).join(', ')}`]),
              ...(roleWord ? [] : [`the new role: ${ROLES.join(', ')}`]),
            ]
            return textResult(
              `Not changed yet. Ask the user for: ${needs.join('; ')}. Then repeat the request with all details.`,
            )
          }
          roleWord = text(reply.answers.role) ?? roleWord
          if (bad().length) return inputError(bad().join(' '))
          const picked = reply.answers.member
          if (!member && typeof picked === 'string') member = members[options.indexOf(picked)]
        }
        if (!member || !roleWord) return textResult('Cancelled. Nothing was changed.')

        const next = toRole(roleWord)!
        if (roleName(next) === member.role) {
          return textResult(
            `${memberLabel(member)} already has the role ${member.role}. Nothing was changed.`,
          )
        }
        const summary = [
          `Camp: ${campLabel(found)}`,
          `Person: ${memberLabel(member)}`,
          '',
          `Role: ${member.role} → ${roleName(next)}`,
        ].join('\n')
        const stop = await confirmed(
          server,
          ctx.config,
          summary,
          'Save the change',
          confirm,
          'changed',
        )
        if (stop) return textResult(stop)

        const { body } = await ctx.client.patch<CampCollaboration>(
          `/camp_collaborations/${member.id}`,
          { body: { role: next }, camp: found.id },
        )
        return dataResult('Role changed.', {
          camp: campLabel(found),
          person: memberLabel(member),
          role: roleName(body.role),
        })
      }),
  )
}
