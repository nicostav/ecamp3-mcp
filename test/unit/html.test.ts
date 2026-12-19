import { describe, expect, it } from 'vitest'
import { htmlToMarkdown, markdownToHtml } from '../../src/render/html.js'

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

  it('does not rebuild a tag from nested or unclosed markup', () => {
    expect(htmlToMarkdown('<<script>script>alert(1)<</script>/script>')).toBe('alert(1)')
    expect(htmlToMarkdown('<p>a</p><scr<b>ipt>x')).toBe('a\n\nx')
    expect(htmlToMarkdown('<p>text</p><script')).toBe('text')
    expect(htmlToMarkdown('<p>text</p><script x<')).toBe('text')
    expect(htmlToMarkdown('<p>text</p><script a <b')).toBe('text')
    expect(htmlToMarkdown('<<<script>script>x')).not.toContain('<')
    expect(htmlToMarkdown('<p>1 &lt; 2 and 3 &gt; 2</p>')).toBe('1 < 2 and 3 > 2')
  })

  it('returns an empty string for empty content', () => {
    expect(htmlToMarkdown('')).toBe('')
    expect(htmlToMarkdown('<p></p>')).toBe('')
  })
})

describe('markdownToHtml', () => {
  it('converts paragraphs, line breaks and emphasis', () => {
    expect(markdownToHtml('One **bold** and *soft*\n\nTwo\nlines')).toBe(
      '<p>One <strong>bold</strong> and <em>soft</em></p><p>Two<br>lines</p>',
    )
  })

  it('converts bullet and numbered lists, also right after a paragraph', () => {
    expect(markdownToHtml('Intro\n- a\n- **b**\n\n1. x\n2. y')).toBe(
      '<p>Intro</p><ul><li>a</li><li><strong>b</strong></li></ul><ol><li>x</li><li>y</li></ol>',
    )
  })

  it('converts headings and safe links only', () => {
    expect(markdownToHtml('## Title\n\n[site](https://example.com/a?x=1&y=2)')).toBe(
      '<h2>Title</h2><p><a href="https://example.com/a?x=1&amp;y=2">site</a></p>',
    )
    expect(markdownToHtml('[x](javascript:alert(1))')).toBe('<p>[x](javascript:alert(1))</p>')
  })

  it('escapes markup so nothing can be injected', () => {
    expect(markdownToHtml('<script>alert("x")</script> & <b>b</b>')).toBe(
      '<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &lt;b&gt;b&lt;/b&gt;</p>',
    )
  })

  it('leaves stray asterisks and times alone', () => {
    expect(markdownToHtml('2 * 3 = 6, 5*4 and a*b')).toBe('<p>2 * 3 = 6, 5*4 and a*b</p>')
  })

  it('returns an empty string for empty input', () => {
    expect(markdownToHtml('')).toBe('')
    expect(markdownToHtml(' \n\n ')).toBe('')
  })

  it('round-trips through htmlToMarkdown', () => {
    const md =
      '# Title\n\nOne **bold** and *soft*\nnext line\n\n- a\n- b\n\n1. x\n2. y\n\n[site](https://example.com)'
    expect(htmlToMarkdown(markdownToHtml(md))).toBe(md)
    expect(htmlToMarkdown(markdownToHtml('a & b <i>'))).toBe('a & b <i>')
  })
})
