import type { EcampClient, QueryValue } from './http.js'

export interface HalLink {
  href: string
  templated?: boolean
}

export type HalLinks = Record<string, HalLink | HalLink[] | null | undefined>

export interface HalResource {
  _links?: HalLinks
  _embedded?: Record<string, HalResource | HalResource[] | undefined>
  id?: string
  [field: string]: unknown
}

export interface HalCollection<T extends HalResource = HalResource> {
  _links?: HalLinks
  totalItems?: number
  _embedded?: { items?: T[] }
}

// --- reading resources ------------------------------------------------------------------------

/** The `href` of a single link, or undefined for missing, null or list-valued links. */
export function linkHref(resource: { _links?: HalLinks }, rel: string): string | undefined {
  const link = resource._links?.[rel]
  return link && !Array.isArray(link) ? link.href : undefined
}

/** All hrefs of a link relation, whether it holds one link or a list. */
export function linkHrefs(resource: { _links?: HalLinks }, rel: string): string[] {
  const link = resource._links?.[rel]
  if (!link) return []
  return (Array.isArray(link) ? link : [link]).map((l) => l.href)
}

/** The embedded resource for a relation that points to a single resource. */
export function embeddedOne<T extends HalResource = HalResource>(
  resource: HalResource,
  rel: string,
): T | undefined {
  const value = resource._embedded?.[rel]
  return value && !Array.isArray(value) ? (value as T) : undefined
}

/** The embedded resources for a relation that points to many (empty when not embedded). */
export function embeddedMany<T extends HalResource = HalResource>(
  resource: HalResource,
  rel: string,
): T[] {
  const value = resource._embedded?.[rel]
  if (!value) return []
  return (Array.isArray(value) ? value : [value]) as T[]
}

/** The ID in an IRI: its last path segment, ignoring query, fragment and trailing slashes. */
export function iriId(iri: string): string {
  const path = iri.split(/[?#]/)[0] ?? ''
  const id = path.replace(/\/+$/, '').split('/').pop()
  if (!id) throw new Error(`Not an IRI: ${iri}`)
  return decodeURIComponent(id)
}

// --- IRIs and API paths -----------------------------------------------------------------------

/**
 * Converts between the two ways of naming a resource:
 *  - IRI / HAL href, `/api/camps/abc` (what eCamp returns and expects in request bodies)
 *  - API path, `/camps/abc` (what `EcampClient` takes, relative to `ECAMP_API_URL`)
 */
export class IriMapper {
  private readonly origin: string
  private readonly prefix: string

  constructor(apiUrl: string) {
    const url = new URL(apiUrl)
    this.origin = url.origin
    this.prefix = url.pathname.replace(/\/+$/, '')
  }

  /** `/api/camps/abc?x=1` becomes `/camps/abc?x=1`. Rejects anything outside the API. */
  toApiPath(href: string): string {
    let path = href
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      const url = new URL(href)
      if (url.origin !== this.origin) throw new Error(`Link points outside the eCamp API: ${href}`)
      path = url.pathname + url.search
    }
    const pathname = path.split(/[?#]/)[0] ?? ''
    if (pathname !== this.prefix && !pathname.startsWith(`${this.prefix}/`)) {
      throw new Error(`Link points outside the eCamp API: ${href}`)
    }
    return path.slice(this.prefix.length) || '/'
  }

  /** `/camps/abc` becomes `/api/camps/abc`. */
  toIri(apiPath: string): string {
    return `${this.prefix}${apiPath}`
  }
}

// --- fetching ---------------------------------------------------------------------------------

export interface CollectionResult<T> {
  items: T[]
  /** Total reported by the server (may exceed `items.length` only if pages were cut off). */
  totalItems: number
}

const MAX_PAGES = 50

/** Thin HAL layer over `EcampClient`. */
export class HalClient {
  readonly iris: IriMapper

  constructor(
    readonly client: EcampClient,
    apiUrl: string,
  ) {
    this.iris = new IriMapper(apiUrl)
  }

  /** GET a single resource by API path or by IRI/href. */
  async getResource<T extends HalResource = HalResource>(
    pathOrHref: string,
    query?: Record<string, QueryValue | undefined>,
  ): Promise<T> {
    const { body } = await this.client.get<T>(this.toPath(pathOrHref), { query })
    return body
  }

  /**
   * GET a collection and return the embedded items, following `next` links until the last page.
   * Throws if the collection lists items but does not embed them, instead of silently issuing
   * one request per item.
   */
  async getCollection<T extends HalResource = HalResource>(
    pathOrHref: string,
    query?: Record<string, QueryValue | undefined>,
  ): Promise<CollectionResult<T>> {
    const items: T[] = []
    let totalItems = 0
    let path: string | undefined = this.toPath(pathOrHref)
    let options: { query?: Record<string, QueryValue | undefined> } = { query }
    const seen = new Set<string>()

    for (let page = 0; path !== undefined; page++) {
      if (page >= MAX_PAGES || seen.has(path)) {
        throw new Error(`Collection paging did not terminate after ${page} pages.`)
      }
      seen.add(path)

      const { body } = await this.client.get<HalCollection<T>>(path, options)
      const embedded = body._embedded?.items
      if (!embedded && linkHrefs(body, 'items').length > 0) {
        throw new Error(`Collection ${path} does not embed its items.`)
      }
      items.push(...(embedded ?? []))
      totalItems = body.totalItems ?? items.length

      const next = linkHref(body, 'next')
      path = next ? this.iris.toApiPath(next) : undefined
      options = {} // `next` already carries the full query string
    }
    return { items, totalItems }
  }

  private toPath(pathOrHref: string): string {
    // Absolute URLs must belong to the API (mapped or rejected). Otherwise IRIs
    // (`/api/camps/x`) are mapped to API paths, and API paths (`/camps`) pass through.
    if (/^[a-z][a-z0-9+.-]*:/i.test(pathOrHref)) return this.iris.toApiPath(pathOrHref)
    try {
      return this.iris.toApiPath(pathOrHref)
    } catch {
      return pathOrHref
    }
  }
}
