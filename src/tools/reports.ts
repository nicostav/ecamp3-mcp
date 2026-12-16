import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { programStats } from '../reports/program.js'
import { loadCampDataFor } from './activities.js'
import { loadCamps } from './camps.js'
import { campLabel, resolveCamp } from './resolve.js'
import { dataResult, runTool, type ToolContext } from './result.js'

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
}
