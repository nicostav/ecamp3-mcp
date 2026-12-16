import type { ActivityInfo } from '../tools/activities.js'

export interface SearchEntry {
  camp: string
  activity: ActivityInfo
  /** The activity's content as plain Markdown text. */
  content: string
}

export interface SearchHit {
  camp: string
  title: string
  start?: string
  category?: string
  location?: string
  /** Where the words were found. */
  foundIn: ('title' | 'location' | 'content')[]
  /** A short piece of the content around the first match, when the content matched. */
  snippet?: string
}

function withoutRank(hit: SearchHit & { rank: number }): SearchHit {
  const copy: Partial<SearchHit & { rank: number }> = { ...hit }
  delete copy.rank
  return copy as SearchHit
}

const SNIPPET = 160
const squash = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The words of a query: split on spaces, `"quoted phrases"` stay together. Case-insensitive. */
export function words(query: string): string[] {
  const found: string[] = []
  for (const m of query.matchAll(/"([^"]+)"|(\S+)/g)) {
    const word = (m[1] ?? m[2] ?? '').trim().toLowerCase()
    if (word) found.push(word)
  }
  return found
}

function snippetOf(content: string, terms: readonly string[]): string {
  const text = squash(content)
  const lower = text.toLowerCase()
  const at = Math.min(...terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0))
  const from = Math.max(0, at - Math.floor(SNIPPET / 3))
  const piece = text.slice(from, from + SNIPPET)
  return `${from > 0 ? '…' : ''}${piece}${from + SNIPPET < text.length ? '…' : ''}`
}

/**
 * Pure: activities whose title, location or content contain all words of the query (each word as
 * a part of a word, case-insensitive). Title matches come first, then newer camps' order as given.
 */
export function searchActivities(
  entries: readonly SearchEntry[],
  query: string,
  limit = 30,
): { total: number; hits: SearchHit[] } {
  const terms = words(query)
  if (!terms.length) return { total: 0, hits: [] }

  const hits: (SearchHit & { rank: number })[] = []
  for (const { camp, activity: a, content } of entries) {
    const title = a.title.toLowerCase()
    const location = a.location.toLowerCase()
    const body = content.toLowerCase()
    if (!terms.every((t) => title.includes(t) || location.includes(t) || body.includes(t))) continue

    const foundIn = (
      [
        terms.some((t) => title.includes(t)) && 'title',
        terms.some((t) => location.includes(t)) && 'location',
        terms.some((t) => body.includes(t)) && 'content',
      ] as const
    ).filter((v): v is 'title' | 'location' | 'content' => Boolean(v))

    hits.push({
      rank: foundIn.includes('title') ? 0 : foundIn.includes('location') ? 1 : 2,
      camp,
      title: a.title,
      ...(a.schedule[0] ? { start: a.schedule[0].start } : {}),
      ...(a.category ? { category: `${a.category.short} ${a.category.name}` } : {}),
      ...(a.location ? { location: a.location } : {}),
      foundIn,
      ...(foundIn.includes('content')
        ? {
            snippet: snippetOf(
              content,
              terms.filter((t) => body.includes(t)),
            ),
          }
        : {}),
    })
  }
  // Array.sort is stable: within a rank the order of the entries is kept.
  hits.sort((a, b) => a.rank - b.rank)
  return { total: hits.length, hits: hits.slice(0, limit).map((hit) => withoutRank(hit)) }
}
