import type { ActivityInfo } from '../tools/activities.js'

export const CHECKS = ['no responsible', 'no time slot', 'no content'] as const
export type Check = (typeof CHECKS)[number]

export interface Incomplete {
  title: string
  category?: string
  progress?: string
  start?: string
  missing: Check[]
}

/**
 * Pure: activities that miss something. `hasContent` tells per root content node whether the
 * activity has any content; activities whose content is unknown are not flagged for it.
 * `checks` limits what is looked for (default: all); `progress` keeps only activities with that
 * progress label (case-insensitive, `none` for activities without one).
 */
export function findIncomplete(
  activities: readonly ActivityInfo[],
  hasContent: ReadonlyMap<string, boolean>,
  options: { checks?: readonly Check[]; progress?: string } = {},
): Incomplete[] {
  const checks = new Set<Check>(options.checks?.length ? options.checks : CHECKS)
  const progress = options.progress?.trim().toLowerCase()

  return activities
    .filter((a) =>
      !progress
        ? true
        : progress === 'none'
          ? a.progress === null
          : a.progress?.toLowerCase() === progress,
    )
    .flatMap((a): Incomplete[] => {
      const missing: Check[] = []
      if (checks.has('no responsible') && a.responsible.length === 0) missing.push('no responsible')
      if (checks.has('no time slot') && a.schedule.length === 0) missing.push('no time slot')
      if (checks.has('no content') && a.root && hasContent.get(a.root) === false) {
        missing.push('no content')
      }
      return missing.length
        ? [
            {
              title: a.title,
              ...(a.category ? { category: `${a.category.short} ${a.category.name}` } : {}),
              ...(a.progress ? { progress: a.progress } : {}),
              ...(a.schedule[0] ? { start: a.schedule[0].start } : {}),
              missing,
            },
          ]
        : []
    })
}
