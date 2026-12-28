export const GREPTIMEDB_GITHUB_REPO = 'https://github.com/GreptimeTeam/greptimedb'

const RELEASE_TAG_RE = /^v\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/i
const GIT_COMMIT_RE = /^[0-9a-f]{7,40}$/i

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

/**
 * Extract a clean hex Git commit SHA (stripping optional "-dirty" suffix).
 */
export function extractValidGitCommit(commit: string | null | undefined): string | null {
  const cleaned = (commit || '').trim().replace(/-dirty$/i, '')
  if (!cleaned || !GIT_COMMIT_RE.test(cleaned)) return null
  return cleaned.toLowerCase()
}

/**
 * Format a Git commit hash to 7 characters for compact UI pills.
 */
export function formatShortCommit(commit: string | null | undefined): string {
  const sha = extractValidGitCommit(commit)
  if (sha) return sha.slice(0, 7)
  return (commit || '').trim()
}

/**
 * Build a GitHub commit URL for a valid GreptimeDB commit SHA.
 */
export function buildGreptimeCommitUrl(commit: string | null | undefined): string | null {
  const sha = extractValidGitCommit(commit)
  if (!sha) return null
  return `${GREPTIMEDB_GITHUB_REPO}/commit/${encodeURIComponent(sha)}`
}
