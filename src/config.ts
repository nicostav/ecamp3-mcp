import { z } from 'zod'

export type Auth =
  | { type: 'password'; email: string; password: string }
  // VERIFY: fragile fallback for SSO users, cookies copied from the browser expire
  | { type: 'cookies'; jwtHp: string; jwtS: string }

export interface Config {
  /** API root without trailing slash, e.g. `http://localhost:3000/api` */
  apiUrl: string
  auth: Auth
  /** Prefix of the JWT cookies, e.g. `localhost_` locally. Taken from the host when unset. */
  cookiePrefix: string
  readOnly: boolean
  /** Ask the user to confirm every write. Deletes and invitations are always confirmed. */
  confirmWrites: boolean
  /** Empty means no restriction. */
  allowedCamps: string[]
}

/** Thrown for invalid configuration. Messages never contain configured values. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

// Empty strings count as unset so `VAR=` in an env file behaves like a missing variable. So does
// a placeholder such as `${user_config.allowed_camps}`: the desktop app passes it on unchanged
// when the user left an optional field of the install form empty.
const unset = (v: unknown): unknown =>
  v === '' || (typeof v === 'string' && /^\$\{user_config\.[^}]*\}$/.test(v.trim())) ? undefined : v

const optional = z.preprocess(unset, z.string().optional())

const booleanFlag = z.preprocess(
  (v) => {
    const value = unset(v)
    return typeof value === 'string' ? value.trim().toLowerCase() : value
  },
  z.enum(['true', 'false']).default('false'),
)

const envSchema = z.object({
  ECAMP_API_URL: z.string().min(1, 'is required'),
  ECAMP_EMAIL: optional,
  ECAMP_PASSWORD: optional,
  ECAMP_JWT_HP: optional,
  ECAMP_JWT_S: optional,
  ECAMP_COOKIE_PREFIX: optional,
  ECAMP_READ_ONLY: booleanFlag,
  ECAMP_CONFIRM_WRITES: booleanFlag,
  ECAMP_ALLOWED_CAMPS: optional,
})

function parseApiUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ConfigError('ECAMP_API_URL: is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('ECAMP_API_URL: must use http or https')
  }
  // A bare host such as https://app.ecamp3.ch means the API under /api, like the web app uses.
  const path = url.pathname.replace(/\/+$/, '')
  return path === '' && !url.search && !url.hash ? `${url.origin}/api` : raw.replace(/\/+$/, '')
}

/** eCamp names its cookies after the host: `app.ecamp3.ch` gives `app_ecamp3_ch_`. */
function cookiePrefixFor(apiUrl: string): string {
  return `${new URL(apiUrl).hostname.replace(/\./g, '_')}_`
}

function parseAuth(env: z.infer<typeof envSchema>): Auth {
  if (env.ECAMP_EMAIL && env.ECAMP_PASSWORD) {
    return { type: 'password', email: env.ECAMP_EMAIL, password: env.ECAMP_PASSWORD }
  }
  if (env.ECAMP_EMAIL || env.ECAMP_PASSWORD) {
    throw new ConfigError('ECAMP_EMAIL and ECAMP_PASSWORD must be set together')
  }
  if (env.ECAMP_JWT_HP && env.ECAMP_JWT_S) {
    return { type: 'cookies', jwtHp: env.ECAMP_JWT_HP, jwtS: env.ECAMP_JWT_S }
  }
  if (env.ECAMP_JWT_HP || env.ECAMP_JWT_S) {
    throw new ConfigError('ECAMP_JWT_HP and ECAMP_JWT_S must be set together')
  }
  throw new ConfigError(
    'no credentials: set ECAMP_EMAIL and ECAMP_PASSWORD (or ECAMP_JWT_HP and ECAMP_JWT_S)',
  )
}

/** Parse and validate configuration from environment variables. */
export function parseConfig(env: Record<string, string | undefined>): Config {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    // Report variable names and rules only, never the values.
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    throw new ConfigError(`invalid configuration: ${problems.join('; ')}`)
  }
  const e = parsed.data
  const apiUrl = parseApiUrl(e.ECAMP_API_URL)
  return {
    apiUrl,
    auth: parseAuth(e),
    cookiePrefix: e.ECAMP_COOKIE_PREFIX ?? cookiePrefixFor(apiUrl),
    readOnly: e.ECAMP_READ_ONLY === 'true',
    confirmWrites: e.ECAMP_CONFIRM_WRITES === 'true',
    allowedCamps: (e.ECAMP_ALLOWED_CAMPS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== ''),
  }
}

/** Config safe to log: credentials replaced by a marker. */
export function redactConfig(config: Config): Record<string, unknown> {
  return {
    ...config,
    auth:
      config.auth.type === 'password'
        ? { type: 'password', email: config.auth.email, password: '***' }
        : { type: 'cookies', jwtHp: '***', jwtS: '***' },
  }
}
