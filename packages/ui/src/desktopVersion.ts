export interface DesktopBuild {
  version?: string
  buildChannel?: 'local' | 'preview' | 'release'
  buildId?: string
}

function parts(version?: string) {
  if (!version || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version)) return
  const numbers = version.split('.').map(Number)
  if (numbers.join('.') === version && numbers.every((n) => n <= 65535)) return numbers
}

// A commit hash identifies a build but cannot tell us which commit is newer.
// Compare the desktop app only, never infer a browser store release from it.
export function desktopStatus(installed: DesktopBuild, latest: DesktopBuild) {
  const here = parts(installed.version), there = parts(latest.version)
  if (!here || !there || !latest.buildChannel || latest.buildChannel === 'local') return 'unknown'
  for (let i = 0; i < 3; i++) {
    if (here[i]! < there[i]!) return 'available'
    if (here[i]! > there[i]!) return 'ahead'
  }
  if (!installed.buildChannel) return 'unknown'
  if (installed.buildChannel === 'local') return 'local'
  if (installed.buildChannel !== latest.buildChannel)
    return latest.buildChannel === 'release' ? 'available' : 'stable'
  if (!installed.buildId || !latest.buildId) return 'unknown'
  return installed.buildId === latest.buildId ? 'current' : 'different'
}
