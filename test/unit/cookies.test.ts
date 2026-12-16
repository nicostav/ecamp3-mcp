import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { CookieJar } from '../../src/client/cookies.js'

const local = new URL('http://localhost:3000/api/camps')
const remoteHttp = new URL('http://ecamp.example.org/api/camps')
const remoteHttps = new URL('https://ecamp.example.org/api/camps')

describe('CookieJar', () => {
  it('stores cookies from Set-Cookie headers and sends them back', () => {
    const jar = new CookieJar()
    jar.storeFromHeaders(['a=1; path=/; HttpOnly', 'b=2; path=/; samesite=strict'])
    expect(jar.headerFor(local)).toBe('a=1; b=2')
  })

  it('returns undefined when the jar is empty', () => {
    expect(new CookieJar().headerFor(local)).toBeUndefined()
  })

  it('keeps "=" characters inside values', () => {
    const jar = new CookieJar()
    jar.storeFromHeaders(['a=x=y==; path=/'])
    expect(jar.get('a')).toBe('x=y==')
  })

  it('overwrites a cookie with the same name', () => {
    const jar = new CookieJar()
    jar.storeFromHeaders(['a=1'])
    jar.storeFromHeaders(['a=2'])
    expect(jar.get('a')).toBe('2')
  })

  it('ignores malformed headers', () => {
    const jar = new CookieJar()
    jar.storeFromHeaders(['', '=novalue', 'noequals'])
    expect(jar.names()).toEqual([])
  })

  it('deletes a cookie on Max-Age=0', () => {
    const jar = new CookieJar()
    jar.storeFromHeaders(['a=1'])
    jar.storeFromHeaders(['a=; Max-Age=0'])
    expect(jar.has('a')).toBe(false)
  })

  it('deletes a cookie whose Expires is in the past', () => {
    const jar = new CookieJar()
    jar.storeFromHeaders(['a=1'])
    jar.storeFromHeaders(['a=; Expires=Thu, 01 Jan 1970 00:00:00 GMT'])
    expect(jar.has('a')).toBe(false)
  })

  it('expires cookies using Max-Age and the injected clock', () => {
    let now = 1_000_000
    const jar = new CookieJar(() => now)
    jar.storeFromHeaders(['a=1; Max-Age=60'])
    now += 59_000
    expect(jar.has('a')).toBe(true)
    now += 2_000
    expect(jar.has('a')).toBe(false)
  })

  it('prefers Max-Age over Expires', () => {
    const now = Date.parse('2026-01-01T00:00:00Z')
    const jar = new CookieJar(() => now)
    jar.storeFromHeaders(['a=1; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=60'])
    expect(jar.has('a')).toBe(true)
  })

  describe('Secure cookies', () => {
    it('are sent over http to localhost', () => {
      const jar = new CookieJar()
      jar.storeFromHeaders(['a=1; Secure'])
      expect(jar.headerFor(local)).toBe('a=1')
      expect(jar.headerFor(new URL('http://127.0.0.1:3000/api'))).toBe('a=1')
    })

    it('are withheld over http to other hosts', () => {
      const jar = new CookieJar()
      jar.storeFromHeaders(['a=1; Secure', 'b=2'])
      expect(jar.headerFor(remoteHttp)).toBe('b=2')
    })

    it('are sent over https', () => {
      const jar = new CookieJar()
      jar.storeFromHeaders(['a=1; Secure'])
      expect(jar.headerFor(remoteHttps)).toBe('a=1')
    })
  })

  it('does not expose values through JSON or inspect', () => {
    const jar = new CookieJar()
    jar.storeFromHeaders(['jwt=super-secret-token'])
    expect(JSON.stringify(jar)).not.toContain('super-secret-token')
    expect(inspect(jar)).not.toContain('super-secret-token')
    expect(inspect(jar)).toContain('jwt')
  })
})
