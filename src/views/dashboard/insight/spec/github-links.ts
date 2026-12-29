export const GREPTIMEDB_GITHUB_REPO = 'https://github.com/GreptimeTeam/greptimedb'

const RELEASE_TAG_RE = /^v\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/i

/**
 * Normalize a GreptimeDB version string (e.g. "1.4.0-beta.3" -> "v1.4.0-beta.3").
 */
export function normalizeVersionTag(version: string | null | undefined): string {
  const trimmed = (version || '').trim()
  if (!trimmed) return ''
  return trimmed.startsWith('v') || trimmed.startsWith('V') ? `v${trimmed.slice(1)}` : `v${trimmed}`
}

/**
 * Build a verified GitHub Release tag URL for official GreptimeDB semver / pre-release tags.
 * Returns null for local/nightly/dev builds that do not have a release tag on GitHub.
 */
export function buildGreptimeReleaseUrl(version: string | null | undefined): string | null {
  const tag = normalizeVersionTag(version)
  if (!tag || !RELEASE_TAG_RE.test(tag)) return null
  return `${GREPTIMEDB_GITHUB_REPO}/releases/tag/${encodeURIComponent(tag)}`
}
