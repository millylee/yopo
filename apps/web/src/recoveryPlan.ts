import { t } from './i18n.ts'
import type { CleanupPreview, ConflictPreview, NodeRecord, Resolution, RestorePreview, WebCommand } from '@yopo/protocol'

export function recoveryStats(preview: RestorePreview) {
  let restored = 0, trashed = 0, updated = 0
  for (const { before, after } of preview.changes) {
    if (after.deletedAt !== null && before?.deletedAt === null) trashed++
    else if (after.deletedAt === null && before?.deletedAt !== null) restored++
    else updated++
  }
  return { restored, trashed, updated, renamed: preview.spaces.length }
}

export function retentionDays(value: string) {
  if (!/^\d+$/.test(value) || Number(value) > 3650) throw new Error(t("请填写 0 到 3650 之间的整数。"))
  return Number(value)
}

export function cleanupCommand(preview: CleanupPreview, input: string, confirmed: boolean): WebCommand {
  if (!confirmed || retentionDays(input) !== preview.days) throw new Error(t("请重新核对清理范围。"))
  const { days, revision, token } = preview
  return { action: 'cleanup', days, revision, token, confirmed: true }
}

export function resolutionCommand(
  spaceId: string, preview: ConflictPreview, choices: ReadonlyMap<string,Resolution>, name?: Resolution
): WebCommand {
  const { localName, remoteName, items, revision, tag } = preview
  if ((localName !== remoteName && !name) || items.some(item => !choices.has(item.id)))
    throw new Error(t("请为每一处差异选择要保留的版本。"))
  return { action: 'sync', spaceId, revision, tag, resolve: 'items',
    choices: Object.fromEntries(items.map(item => [item.id, choices.get(item.id)!])),
    nameChoice: name ?? 'local' }
}

// Build paths from each version independently, without walking into a stale cycle.
export function recordPath(node: NodeRecord, tree: ReadonlyMap<string, NodeRecord>) {
  const parents: string[] = []
  const seen = new Set([node.id])
  let id = node.parentId
  while (id) {
    const parent = tree.get(id)
    if (!parent || seen.has(id)) return ['…', ...parents]
    seen.add(id)
    parents.unshift(parent.title)
    id = parent.parentId
  }
  return parents
}
