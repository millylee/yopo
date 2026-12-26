import type { QuickOptions, QuickSave } from '@yopo/protocol'
import type { managementContext } from './management.ts'
import { projection } from './reconcile.ts'
import { requireSafe, safeUrl } from './tree.ts'
import type { NodeRecord, TransferJob } from './types.ts'

type Context = Awaited<ReturnType<typeof managementContext>>

export function quickOptions({ view, tree, mapped }: Context): QuickOptions {
  requireSafe(!view.blocked, view.blocked ?? '请先完成同步。')
  const paths = new Map<string, string>()
  const folders: QuickOptions['folders'] = []
  for (const n of tree.rows) {
    if (n.type !== 'folder' || !mapped.has(n.id) || !view.spaces.some((s) => s.id === n.spaceId)) continue
    const parent = n.parentId ? paths.get(n.parentId) : undefined
    const path = (parent ? parent + ' / ' : '') + (n.title || '未命名')
    paths.set(n.id, path)
    folders.push({ id: n.id, spaceId: n.spaceId, path })
  }
  return { kind: 'quick', stamp: view.stamp, spaces: view.spaces, active: view.active, folders }
}

export function quickPlan(ctx: Context, request: QuickSave): TransferJob {
  const { remote, board, binding, tree } = ctx
  const options = quickOptions(ctx)
  const { spaceId, parentId } = request
  requireSafe(options.stamp === request.stamp, '书签库已变化，请重新打开快捷收藏。')
  requireSafe(
    options.spaces.some((s) => s.id === spaceId) &&
      (parentId === null || options.folders.some((f) => f.id === parentId && f.spaceId === spaceId)),
    '所选空间或文件夹不可用。',
  )
  requireSafe(
    typeof request.url === 'string' && request.url.length <= 16384 && safeUrl(request.url),
    '请填写有效的 HTTP 或 HTTPS 网址。',
  )
  const parsed = new URL(request.url)
  const title = request.title.trim() || parsed.hostname
  requireSafe(title.length <= 4096 && parsed.href.length <= 16384, '网址或标题过长。')
  const siblings = (parentId ? tree.children.get(parentId) : tree.spaces.get(spaceId)) ?? []
  requireSafe(
    !siblings.some((n) => n.type === 'bookmark' && new URL(n.url).href === parsed.href),
    '此目录已有相同网址，未重复收藏。',
  )
  const last = siblings.at(-1)?.sort ?? 0
  requireSafe(Number.isFinite(last + 1024) && last + 1024 > last, '目录排序超出范围。')
  const after: NodeRecord = {
    id: crypto.randomUUID(),
    spaceId,
    parentId,
    title,
    url: parsed.href,
    type: 'bookmark',
    sort: last + 1024,
    deletedAt: null,
  }
  const plan = projection(board, binding, { ...remote, nodes: [...remote.nodes, after] })
  const step = plan.steps[0]
  requireSafe(
    plan.steps.length === 1 && step?.kind === 'create' && step.id === '@' + after.id,
    '存在相同的旧固定项或未同步的修改，请先核对书签。',
  )
  return {
    before: board,
    binding,
    plan,
    request: {
      action: 'apply',
      clientId: binding.clientId,
      transfer: true,
      revision: remote.revision,
      id: crypto.randomUUID(),
      changes: [{ before: null, after }],
    },
  }
}
