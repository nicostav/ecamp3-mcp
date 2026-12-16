import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Period } from '../client/types.js'
import { loadCampDataFor, type ActivityInfo, type CampData } from './activities.js'
import type { Answers } from './ask.js'
import { loadCamps, type CampInfo } from './camps.js'
import { campNeed, choice, fillIn, pickedCamp, text, type Need, type Words } from './flow.js'
import { campLabel, activityLabel, resolveActivity, resolveCamp } from './resolve.js'
import { textResult, type ToolContext } from './result.js'
import type { Moment } from './times.js'

export interface Picked {
  camp: CampInfo
  data: CampData
  activity: ActivityInfo
  /** Answers to the extra questions asked together with the camp. */
  answers: Answers
}

/**
 * Find the camp and the activity the user means. Missing camp and missing extra details are asked
 * in one form, a missing activity in a second one (its options depend on the camp).
 */
export async function pickActivity(
  ctx: ToolContext,
  server: McpServer,
  input: { camp?: string; activity?: string; extra?: Record<string, Need> },
  words: Words,
  noCamps: string,
): Promise<Picked | { stop: CallToolResult }> {
  const camps = await loadCamps(ctx, await ctx.client.currentUserIri())
  if (camps.length === 0) return { stop: textResult(noCamps) }
  let camp = text(input.camp) ? resolveCamp(text(input.camp)!, camps) : undefined

  const needs: Record<string, Need> = {
    ...(camp ? {} : { camp: campNeed(camps) }),
    ...input.extra,
  }
  const first = await fillIn(
    server,
    camp ? campLabel(camp) : 'Which camp, and what should change?',
    needs,
    words,
  )
  if ('stop' in first) return first
  camp ??= pickedCamp(first.answers.camp, camps)
  if (!camp) return { stop: textResult(words.cancelled) }

  const data = await loadCampDataFor(ctx, camp, await ctx.client.currentUserIri())
  if (data.activities.length === 0) return { stop: textResult('This camp has no activities.') }
  let activity = text(input.activity)
    ? resolveActivity(text(input.activity)!, data.activities)
    : undefined
  if (!activity) {
    const options = data.activities.map(activityLabel)
    const second = await fillIn(
      server,
      campLabel(camp),
      { activity: choice('Activity', options, 'which activity') },
      words,
    )
    if ('stop' in second) return second
    activity = data.activities[options.indexOf(String(second.answers.activity))]
  }
  if (!activity) return { stop: textResult(words.cancelled) }
  return { camp, data, activity, answers: first.answers }
}

/** Pure: the period a moment belongs to. Hours before 06:00 still count to the day before. */
export function periodFor<T extends Pick<Period, 'start' | 'end'>>(
  periods: readonly T[],
  moment: Moment,
): T | undefined {
  const inside = (day: string): T | undefined => periods.find((p) => day >= p.start && day <= p.end)
  const found = inside(moment.date)
  if (found || moment.time >= '06:00') return found
  const before = new Date(Date.parse(`${moment.date}T00:00:00Z`) - 86_400_000)
  return inside(before.toISOString().slice(0, 10))
}
