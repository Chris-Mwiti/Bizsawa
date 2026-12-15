/**
 * Minimal dotted-version comparison for the minimum-supported-version gate.
 * Accepts `1`, `1.2`, or `1.2.3`, optionally followed by a prerelease/build
 * suffix (which is ignored). Returns null for anything else so a malformed
 * server value fails open instead of blocking every user.
 */
export function parseVersion(
  input: string | null | undefined,
): number[] | null {
  if (!input) return null
  const core = input.trim().split(/[+-]/)[0]
  if (!/^\d+(\.\d+){0,2}$/.test(core)) return null
  return core.split('.').map((part) => Number.parseInt(part, 10))
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return 0

  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    const av = a[i] ?? 0
    const bv = b[i] ?? 0
    if (av !== bv) return av < bv ? -1 : 1
  }
  return 0
}

/** True only when both values are valid and `current` is behind `minimum`. */
export function isVersionBelow(current: string, minimum: string): boolean {
  if (!parseVersion(current) || !parseVersion(minimum)) return false
  return compareVersions(current, minimum) < 0
}
