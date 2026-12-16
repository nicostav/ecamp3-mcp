const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
}

/**
 * The HTML eCamp stores is purified to simple markup (p, strong, em, ul/ol/li, br, headings, links).
 * Convert it to Markdown for the model. Unknown tags are dropped; entities are decoded last so
 * that escaped markup stays text.
 */
export function htmlToMarkdown(html: string): string {
  const list = (ordered: boolean) => (_: string, inner: string) => {
    let n = 0
    const items = inner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, text: string) => {
      const line = text.replace(/<\/?p[^>]*>/gi, '').trim()
      return `${ordered ? `${++n}.` : '-'} ${line}\n`
    })
    return `\n\n${items}\n`
  }

  return html
    .replace(/\r/g, '')
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(em|i)>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(
      /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi,
      (_, level: string, text: string) => `\n\n${'#'.repeat(Number(level))} ${text}\n\n`,
    )
    .replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, list(true))
    .replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, list(false))
    .replace(/<\/?p[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
