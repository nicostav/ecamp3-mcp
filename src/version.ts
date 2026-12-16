import { readFileSync } from 'node:fs'

/** The version of package.json, which sits next to the compiled files in every layout. */
function readVersion(): string {
  try {
    const file = new URL('../package.json', import.meta.url)
    return (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export const SERVER_VERSION = readVersion()

/** Sent with every request so eCamp operators can tell this client from a browser. */
export const USER_AGENT = `ecamp3-mcp/${SERVER_VERSION} (+https://github.com/nicostav/ecamp3-mcp)`
