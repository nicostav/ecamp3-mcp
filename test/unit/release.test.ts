import { describe, expect, it } from 'vitest'
import { isSemver, sectionFor, withVersion } from '../../scripts/release.mjs'

const changelog = `# Changelog

## [Unreleased]

## [1.1.0] - 2027-02-01

### Added

- New thing.

## [1.0.0] - 2027-01-01

- First.
`

describe('release helpers', () => {
  it('takes the section of a version', () => {
    expect(sectionFor(changelog, '1.1.0')).toBe('### Added\n\n- New thing.')
    expect(sectionFor(changelog, '1.0.0')).toBe('- First.')
  })

  it('finds nothing for a missing or empty section', () => {
    expect(sectionFor(changelog, '2.0.0')).toBeUndefined()
    expect(sectionFor(changelog, 'Unreleased')).toBeUndefined()
  })

  it('sets the version and keeps the rest', () => {
    expect(JSON.parse(withVersion('{"name":"x","version":"0.0.0"}', '1.2.3'))).toEqual({
      name: 'x',
      version: '1.2.3',
    })
  })

  it('accepts semantic versions only', () => {
    expect(['1.2.3', '1.2.3-rc.1'].every(isSemver)).toBe(true)
    expect(['1.2', 'v1.2.3', ''].some(isSemver)).toBe(false)
  })
})
