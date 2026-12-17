import { describe, expect, it } from 'vitest'
import { ConfigError, parseConfig, redactConfig } from '../../src/config.js'

const base = {
  ECAMP_API_URL: 'http://localhost:3000/api',
  ECAMP_EMAIL: 'a@example.com',
  ECAMP_PASSWORD: 'secret-password-123',
}

describe('parseConfig', () => {
  it('parses password auth with defaults', () => {
    expect(parseConfig(base)).toEqual({
      apiUrl: 'http://localhost:3000/api',
      auth: { type: 'password', email: 'a@example.com', password: 'secret-password-123' },
      cookiePrefix: 'localhost_',
      readOnly: false,
      confirmWrites: false,
      allowedCamps: [],
    })
  })

  it('strips trailing slashes from the API URL', () => {
    expect(parseConfig({ ...base, ECAMP_API_URL: 'http://localhost:3000/api//' }).apiUrl).toBe(
      'http://localhost:3000/api',
    )
  })

  it('adds /api to a bare host and derives the cookie prefix from it', () => {
    const c = parseConfig({ ...base, ECAMP_API_URL: 'https://app.ecamp3.ch/' })
    expect(c.apiUrl).toBe('https://app.ecamp3.ch/api')
    expect(c.cookiePrefix).toBe('app_ecamp3_ch_')
  })

  it('keeps an explicit path and an explicit cookie prefix', () => {
    const c = parseConfig({
      ...base,
      ECAMP_API_URL: 'https://example.org/camps/api',
      ECAMP_COOKIE_PREFIX: 'x_',
    })
    expect(c.apiUrl).toBe('https://example.org/camps/api')
    expect(c.cookiePrefix).toBe('x_')
  })

  it('rejects a missing API URL', () => {
    expect(() => parseConfig({ ...base, ECAMP_API_URL: undefined })).toThrow(ConfigError)
  })

  it.each(['not a url', 'ftp://example.com/api'])('rejects API URL %s', (url) => {
    expect(() => parseConfig({ ...base, ECAMP_API_URL: url })).toThrow(ConfigError)
  })

  it('treats empty strings as unset', () => {
    const c = parseConfig({ ...base, ECAMP_COOKIE_PREFIX: '', ECAMP_ALLOWED_CAMPS: '' })
    expect(c.cookiePrefix).toBe('localhost_')
    expect(c.allowedCamps).toEqual([])
  })

  it('reads the cookie prefix', () => {
    expect(parseConfig({ ...base, ECAMP_COOKIE_PREFIX: 'localhost_' }).cookiePrefix).toBe(
      'localhost_',
    )
  })

  it('requires email and password together', () => {
    expect(() => parseConfig({ ...base, ECAMP_PASSWORD: undefined })).toThrow(/together/)
    expect(() => parseConfig({ ...base, ECAMP_EMAIL: undefined })).toThrow(/together/)
  })

  it('falls back to JWT cookies', () => {
    const c = parseConfig({
      ECAMP_API_URL: base.ECAMP_API_URL,
      ECAMP_JWT_HP: 'hp',
      ECAMP_JWT_S: 's',
    })
    expect(c.auth).toEqual({ type: 'cookies', jwtHp: 'hp', jwtS: 's' })
  })

  it('requires both JWT cookies', () => {
    expect(() => parseConfig({ ECAMP_API_URL: base.ECAMP_API_URL, ECAMP_JWT_HP: 'hp' })).toThrow(
      /together/,
    )
  })

  it('prefers password auth when both are set', () => {
    const c = parseConfig({ ...base, ECAMP_JWT_HP: 'hp', ECAMP_JWT_S: 's' })
    expect(c.auth.type).toBe('password')
  })

  it('rejects missing credentials', () => {
    expect(() => parseConfig({ ECAMP_API_URL: base.ECAMP_API_URL })).toThrow(/no credentials/)
  })

  it('parses ECAMP_READ_ONLY case-insensitively and rejects other values', () => {
    expect(parseConfig({ ...base, ECAMP_READ_ONLY: 'TRUE' }).readOnly).toBe(true)
    expect(parseConfig({ ...base, ECAMP_READ_ONLY: 'false' }).readOnly).toBe(false)
    expect(() => parseConfig({ ...base, ECAMP_READ_ONLY: 'yes' })).toThrow(ConfigError)
  })

  it('parses ECAMP_CONFIRM_WRITES, off by default, and rejects other values', () => {
    expect(parseConfig(base).confirmWrites).toBe(false)
    expect(parseConfig({ ...base, ECAMP_CONFIRM_WRITES: 'TRUE' }).confirmWrites).toBe(true)
    expect(() => parseConfig({ ...base, ECAMP_CONFIRM_WRITES: 'yes' })).toThrow(ConfigError)
  })

  it('treats unfilled install form placeholders as unset', () => {
    const c = parseConfig({
      ...base,
      ECAMP_READ_ONLY: '${user_config.read_only}',
      ECAMP_CONFIRM_WRITES: '${user_config.confirm_writes}',
      ECAMP_ALLOWED_CAMPS: '${user_config.allowed_camps}',
      ECAMP_COOKIE_PREFIX: '${user_config.cookie_prefix}',
    })
    expect(c.readOnly).toBe(false)
    expect(c.confirmWrites).toBe(false)
    expect(c.allowedCamps).toEqual([])
    expect(c.cookiePrefix).toBe('localhost_')
  })

  it('splits and trims ECAMP_ALLOWED_CAMPS', () => {
    expect(parseConfig({ ...base, ECAMP_ALLOWED_CAMPS: ' a1, b2 ,,c3 ' }).allowedCamps).toEqual([
      'a1',
      'b2',
      'c3',
    ])
  })

  it('never puts configured values into error messages', () => {
    let message = ''
    try {
      parseConfig({ ...base, ECAMP_READ_ONLY: 'secret-password-123' })
    } catch (e) {
      message = (e as Error).message
    }
    expect(message).not.toContain('secret-password-123')
    expect(message).toContain('ECAMP_READ_ONLY')
  })
})

describe('redactConfig', () => {
  it('hides password and JWT cookies', () => {
    const pw = JSON.stringify(redactConfig(parseConfig(base)))
    expect(pw).not.toContain('secret-password-123')
    const jwt = JSON.stringify(
      redactConfig(
        parseConfig({
          ECAMP_API_URL: base.ECAMP_API_URL,
          ECAMP_JWT_HP: 'hp-x',
          ECAMP_JWT_S: 's-x',
        }),
      ),
    )
    expect(jwt).not.toContain('hp-x')
    expect(jwt).not.toContain('s-x')
  })
})
