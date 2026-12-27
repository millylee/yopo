import { bookmarkLink } from './library.ts'
import { checkable } from './organizePlan.ts'
import { t } from './i18n.ts'
import type { NavRow } from './navigationPlan.ts'

// Local preview only. The daemon rechecks both bookmark identity and public DNS.
export function siteTarget(value: string) {
  const url = bookmarkLink(value)
  if (!url || url.protocol !== 'https:') return { reason: t("仅支持 HTTPS") }
  if (url.username || url.password || url.href.split('#')[0].includes('?')) {
    return { reason: t("含登录信息或查询参数") }
  }
  // URL.port drops explicit :443. Reject it just like other explicit ports.
  const authority = /^https:\/\/([^/?#\\]+)/i.exec(value)?.[1]
  if (!authority || authority.includes(':') || !checkable(value)) return { reason: t("本地地址、IP 或指定端口") }
  url.hash = ''
  return { url }
}

export function iconPlan(rows: NavRow[]) {
  const domains = new Map<string, { host: string; id: string; count: number }>()
  const skipped = new Map<string, number>()
  let eligible = 0
  for (const { node, item } of rows) {
    const { reason, url } = item.icon ? { reason: t("已有图标"), url: undefined } : siteTarget(node.url)
    if (!url) {
      skipped.set(reason, (skipped.get(reason) ?? 0) + 1)
      continue
    }
    const host = url.hostname
    const entry = domains.get(host) ?? { host, id: node.id, count: 0 }
    entry.count++
    domains.set(host, entry)
    eligible++
  }
  return { targets: [...domains.values()], skipped, eligible }
}
