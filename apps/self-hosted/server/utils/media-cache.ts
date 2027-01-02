/**
 * Cache policy for proxied remote media.
 *
 * Whether a photo may be shared-cached is decided here, by the app that
 * knows album visibility — not by the upstream storage. Remote providers
 * (OpenList, Google Drive, S3) answer with conservative private headers
 * meant for personal files, which previously leaked through the proxy and
 * made public photos uncacheable by browsers and CDNs alike. This mirrors
 * the local-storage path (see local-media.ts), with shorter shared-cache
 * lifetimes: a photo URL does not change when metadata is edited or the
 * photo later moves into a protected album, so already-cached copies can
 * only be reclaimed by expiry. Restricted media stays `private, no-store`.
 */
export type PublicMediaKind = 'thumbnail' | 'original' | 'live'

export const RESTRICTED_MEDIA_CACHE_CONTROL = 'private, no-store'

export function publicMediaCacheControl(kind: PublicMediaKind): string {
  // Browsers keep one day; shared caches (any CDN) keep thumbnails for
  // 30 days and originals/live videos for 7 days, serving stale for one
  // extra day while revalidating in the background.
  const sharedMaxAge = kind === 'thumbnail' ? 2592000 : 604800
  return `public, max-age=86400, s-maxage=${sharedMaxAge}, stale-while-revalidate=86400`
}

/**
 * Cookie/header names that mark a request as carrying a user session,
 * derived from the configured session name (runtimeConfig.session, set by
 * nuxt-auth-utils) with the module default as fallback. Detecting the
 * session without creating one keeps anonymous media responses free of
 * Set-Cookie; hard-coding the default name would misclassify signed-in
 * admins as anonymous on deployments that rename the session.
 */
export function sessionDetectionNames(
  sessionConfig?: {
    name?: string | null
    sessionHeader?: string | boolean | null
  } | null,
): { cookieName: string; headerName: string | null } {
  const cookieName = sessionConfig?.name || 'nuxt-session'
  // sessionHeader: false disables header-based sessions in h3, so a
  // spoofed header must not count as carrying a session either.
  const headerName =
    sessionConfig?.sessionHeader === false
      ? null
      : typeof sessionConfig?.sessionHeader === 'string'
        ? sessionConfig.sessionHeader.toLowerCase()
        : `x-${cookieName.toLowerCase()}-session`
  return { cookieName, headerName }
}

const normalizeEtag = (value: string) => value.trim().replace(/^W\//, '')

/** Split an If-None-Match list on commas that are outside quoted ETags. */
function splitEtagList(header: string): string[] {
  const values: string[] = []
  let current = ''
  let inQuotes = false
  for (const char of header) {
    if (char === '"') inQuotes = !inQuotes
    if (char === ',' && !inQuotes) {
      values.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  values.push(current.trim())
  return values.filter(Boolean)
}

/**
 * Whether the client's validators still match the upstream object, so the
 * proxy can answer 304 instead of streaming the body again. Range requests
 * must not use this: they need actual bytes (or an upstream 206).
 */
export function mediaNotModified(
  requestHeaders: {
    ifNoneMatch?: string | null
    ifModifiedSince?: string | null
  },
  validators: { etag?: string | null; lastModified?: string | null },
): boolean {
  const { ifNoneMatch, ifModifiedSince } = requestHeaders
  if (ifNoneMatch) {
    // '*' is a wildcard only as the whole header value; a quoted ETag may
    // itself contain commas (or a bare '*'), so split outside quotes only.
    // Callers only ask about objects known to exist, so '*' matches even
    // when the upstream sent no ETag of its own.
    if (ifNoneMatch.trim() === '*') return true
    if (!validators.etag) return false
    const current = normalizeEtag(validators.etag)
    return splitEtagList(ifNoneMatch).some(
      (value) => normalizeEtag(value) === current,
    )
  }
  if (ifModifiedSince && validators.lastModified) {
    const since = new Date(ifModifiedSince).getTime()
    const modified = new Date(validators.lastModified).getTime()
    return (
      Number.isFinite(since) &&
      Number.isFinite(modified) &&
      Math.floor(modified / 1000) <= Math.floor(since / 1000)
    )
  }
  return false
}
