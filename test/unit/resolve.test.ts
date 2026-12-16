import { describe, expect, it } from 'vitest'
import { LookupError } from '../../src/client/errors.js'
import { campLabel, resolveCamp, type Resolvable } from '../../src/tools/resolve.js'

const camp = (title: string, shortTitle: string | null, start?: string): Resolvable => ({
  title,
  shortTitle,
  periods: start ? [{ start }] : [],
})

const camps = [
  camp('Star Wars', 'Sola 2025', '2025-07-12'),
  camp('Pfila 2023', null, '2023-05-01'),
  camp('Pfila 2023', null, '2023-09-01'),
  camp('Sola 2023 Basel', 'Sola 2023', '2023-07-01'),
]

describe('campLabel', () => {
  it('uses the short title and the earliest start', () => {
    expect(
      campLabel({
        title: 'T',
        shortTitle: 'S',
        periods: [{ start: '2025-08-01' }, { start: '2025-07-01' }],
      }),
    ).toBe('S (2025-07-01)')
  })
  it('falls back to the title, and to no date', () => {
    expect(campLabel(camp('Title', null))).toBe('Title')
  })
})

describe('resolveCamp', () => {
  it('matches short title, title and label case-insensitively', () => {
    expect(resolveCamp('sola 2025', camps)).toBe(camps[0])
    expect(resolveCamp('  STAR   wars ', camps)).toBe(camps[0])
    expect(resolveCamp('Sola 2025 (2025-07-12)', camps)).toBe(camps[0])
  })

  it('tells equally named camps apart by the date in the label', () => {
    expect(resolveCamp('Pfila 2023 (2023-09-01)', camps)).toBe(camps[2])
  })

  it('accepts a name contained in exactly one camp', () => {
    expect(resolveCamp('basel', camps)).toBe(camps[3])
  })

  it('lists the candidates when the name is ambiguous', () => {
    expect(() => resolveCamp('Pfila 2023', camps)).toThrow(LookupError)
    expect(() => resolveCamp('Pfila 2023', camps)).toThrow(
      /"Pfila 2023 \(2023-05-01\)", "Pfila 2023 \(2023-09-01\)"/,
    )
    expect(() => resolveCamp('sola', camps)).toThrow(/matches 2 camps/)
  })

  it('says when camps cannot be told apart by name', () => {
    const twins = [camp('Same', null, '2024-01-01'), camp('Same', null, '2024-01-01')]
    expect(() => resolveCamp('Same', twins)).toThrow(/same name and start date/)
  })

  it('lists my camps when nothing matches', () => {
    expect(() => resolveCamp('Nope', camps)).toThrow(/Your camps: "Sola 2025 \(2025-07-12\)"/)
    expect(() => resolveCamp('Nope', [])).toThrow(/Your camps: none/)
  })

  it('rejects an empty name', () => {
    expect(() => resolveCamp('   ', camps)).toThrow(/Give the name of a camp/)
  })
})
