// Presentation only. Persistence, navigation and explicit copy use the original.
export function displayBookmarkUrl(value: string): string {
  if (!value.includes('@')) return value
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return value
    url.username = ''
    url.password = ''
    return url.href
  } catch {
    return value
  }
}
