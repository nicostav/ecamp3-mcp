import { describe, expect, it } from 'vitest'
import { htmlToMarkdown } from '../../src/render/html.js'

describe('htmlToMarkdown', () => {
  it('converts paragraphs, emphasis and line breaks', () => {
    expect(
      htmlToMarkdown('<p>One <strong>bold</strong> and <em>soft</em></p><p>Two<br>lines</p>'),
    ).toBe('One **bold** and *soft*\n\nTwo\nlines')
  })

  it('converts ordered and unordered lists', () => {
    expect(
      htmlToMarkdown('<ul><li>a</li><li><p>b</p></li></ul><ol><li>x</li><li>y</li></ol>'),
    ).toBe('- a\n- b\n\n1. x\n2. y')
  })

  it('converts headings and links', () => {
    expect(htmlToMarkdown('<h2>Title</h2><p><a href="https://example.com">site</a></p>')).toBe(
      '## Title\n\n[site](https://example.com)',
    )
  })

  it('decodes entities after removing tags, so escaped markup stays text', () => {
    expect(htmlToMarkdown('<p>a &amp; b &lt;script&gt;</p>')).toBe('a & b <script>')
  })

  it('returns an empty string for empty content', () => {
    expect(htmlToMarkdown('')).toBe('')
    expect(htmlToMarkdown('<p></p>')).toBe('')
  })
})
