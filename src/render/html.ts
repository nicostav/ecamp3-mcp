const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
}

/**
 * Remove every remaining tag. One pass is not enough: removing the inner tag of `<<b>script>`
 * leaves a new `<script>`, so repeat until nothing changes. When no complete tag is left, a
 * remaining `<` has no `>` after it: that is an unterminated tag, which a browser would also read
 * to the end of the text, so everything from there on is dropped. The result never contains `<`.
 * (eCamp stores a literal `<` as `&lt;`.)
 */
function stripTags(text: string): string {
  let current = text
  for (;;) {
    const next = current.replace(/<[^<>]*>/g, '')
    if (next === current) break
    current = next
  }
  return current.replace(/<[\s\S]*$/, '')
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

  const converted = html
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

  return stripTags(converted)
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Only these link targets are kept; anything else (e.g. `javascript:`) stays plain text. */
const SAFE_URL = /^(https?:\/\/|mailto:)[^\s<>"]+$/i

/** Inline Markdown to HTML. Everything is escaped first, so the input can never add markup. */
function inline(text: string): string {
  return escapeHtml(text)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, label: string, url: string) =>
      SAFE_URL.test(url.replace(/&amp;/g, '&')) ? `<a href="${url}">${label}</a>` : whole,
    )
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*]*?[^\s*])\*(?![*\w])/g, '$1<em>$2</em>')
}

const BULLET = /^\s{0,3}[-*+]\s+(.*)$/
const NUMBERED = /^\s{0,3}\d+[.)]\s+(.*)$/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/

/**
 * Convert the Markdown a model writes into the simple HTML eCamp accepts: paragraphs (a single
 * line break becomes `<br>`), `**bold**`, `*italic*`, bullet and numbered lists, headings and
 * http(s)/mailto links. Everything else is kept as escaped text, so no markup can be injected.
 * Nested lists are not supported; indented items become items of the same list.
 */
export function markdownToHtml(markdown: string): string {
  const out: string[] = []
  let paragraph: string[] = []
  let list: { tag: 'ul' | 'ol'; items: string[] } | undefined

  const flushParagraph = (): void => {
    if (paragraph.length) out.push(`<p>${paragraph.map(inline).join('<br>')}</p>`)
    paragraph = []
  }
  const flushList = (): void => {
    if (list)
      out.push(`<${list.tag}>${list.items.map((i) => `<li>${i}</li>`).join('')}</${list.tag}>`)
    list = undefined
  }

  for (const raw of markdown.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd()
    const heading = HEADING.exec(line)
    const bullet = BULLET.exec(line)
    const numbered = NUMBERED.exec(line)
    if (!line.trim()) {
      flushParagraph()
      flushList()
    } else if (heading) {
      flushParagraph()
      flushList()
      const level = (heading[1] ?? '#').length
      out.push(`<h${level}>${inline(heading[2] ?? '')}</h${level}>`)
    } else if (bullet || numbered) {
      flushParagraph()
      const tag = bullet ? 'ul' : 'ol'
      if (list?.tag !== tag) {
        flushList()
        list = { tag, items: [] }
      }
      list.items.push(inline((bullet ?? numbered)?.[1] ?? ''))
    } else if (list) {
      // A line after a list item continues that item.
      list.items[list.items.length - 1] += ` ${inline(line.trim())}`
    } else {
      paragraph.push(line.trim())
    }
  }
  flushParagraph()
  flushList()
  return out.join('')
}
