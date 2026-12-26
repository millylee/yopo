import { PUBLIC_SPACE } from '@yopo/protocol'
import type {
  Binding,
  BookmarksApi,
  Folder,
  Job,
  NativeNode,
  Plan,
  Progress,
  RootPair,
  Scope,
  Step,
} from './types.ts'

export function requireSafe(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason)
}

function writable(node: NativeNode, scope: Scope): boolean {
  if (node.unmodifiable) return false
  if (scope === 'firefox') return node.source === 'firefox' && node.syncing === undefined
  if (node.source !== undefined && node.source !== 'chromium') return false
  return scope === 'local' ? node.syncing === false : scope === 'account' && node.syncing === true
}

export function safeUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return ['https:', 'http:'].includes(parsed.protocol) && !!parsed.hostname
  } catch {
    return false
  }
}

export function canManage(node: NativeNode, scope: Scope = 'local'): boolean {
  if (!writable(node, scope)) return false
  return node.children ? node.children.every((child) => canManage(child, scope)) : safeUrl(node.url ?? '')
}

function isFolder(node: NativeNode | undefined): node is Folder {
  return Array.isArray(node?.children)
}

const scopeNames: Record<Scope, string> = { local: '本地', account: '账户', firefox: 'Firefox' }

// A Chromium account may hide the empty local pair. Each scope must have
// a complete and unambiguous pair. Firefox has no Chromium sync metadata.
export function rootOptions([root]: NativeNode[]): { choices: RootPair[]; details: string } {
  const folders = root?.children?.filter(isFolder) ?? []
  const choices: RootPair[] = []
  const report: string[] = []
  for (const scope of ['local', 'account', 'firefox'] as const) {
    const matches = (type: string) => folders.filter((n) => n.folderType === type && writable(n, scope))
    const bars = matches('bookmarks-bar')
    const others = matches('other')
    const bar = bars[0],
      other = others[0]
    if (scope !== 'firefox' || folders.some((n) => n.source === 'firefox')) {
      report.push(scopeNames[scope] + ' ' + bars.length + '/' + others.length)
    }
    if (bar && other && bars.length === 1 && others.length === 1 && bar.id !== other.id) {
      choices.push({ scope, bar, other })
    }
  }
  const reason = folders.some(
    (n) => n.source !== 'firefox' && (!n.folderType || typeof n.syncing !== 'boolean'),
  )
    ? '浏览器未提供完整的目录类型或同步标识。'
    : folders.some((n) => n.unmodifiable)
      ? '存在受管理的目录。'
      : ''
  return { choices, details: '可写书签栏/其他书签：' + report.join('，') + '。' + reason }
}

export function roots(tree: NativeNode[], scope: Scope = 'local'): RootPair {
  const { choices, details } = rootOptions(tree)
  const pair = choices.find((c) => c.scope === scope)
  requireSafe(pair, '无法确认' + scopeNames[scope] + '书签目录，已暂停。' + details)
  return pair
}

// Snapshots omit browser-specific metadata. Preserve separators by ID and
// title, without inserting undefined values that get lost in JSON storage.
export function snapshotNode({ id, title, children, url }: NativeNode): NativeNode {
  if (children) return { id, title, children: children.map(snapshotNode) }
  return url === undefined ? { id, title } : { id, title, url }
}

export function fixed(b: Binding, node: NativeNode): boolean {
  return b.fixed.includes(node.id) || (b.scope === 'firefox' && !node.children && node.url === undefined)
}

// Public bookmarks are tracked like other logical nodes, but always live on
// the toolbar. Legacy pins remain unshared until a user approves the import.
export function publicRoots(b: Binding): Set<string> {
  if (b.spaces.some((space) => space.id === PUBLIC_SPACE)) return new Set()
  return new Set(
    b.links.filter((l) => l.node.spaceId === PUBLIC_SPACE && l.node.parentId === null).map((l) => l.native),
  )
}

export function boardFrom(tree: NativeNode[], b: Binding): NativeNode[] {
  const main = singleBoard(tree, b)
  if (!b.peer) return main
  requireSafe(
    b.scope === 'local' &&
      b.peer.scope === 'account' &&
      !b.peer.peer &&
      b.peer.clientId === b.clientId &&
      equal(
        b.spaces.map((s) => s.id),
        b.peer.spaces.map((s) => s.id),
      ),
    '双来源绑定信息不一致，已停止写入。',
  )
  if (b.accountOffline) {
    requireSafe(
      !tree[0]?.children?.some(
        (n) => n.syncing === true && (n.folderType === 'bookmarks-bar' || n.folderType === 'other'),
      ),
      '账户书签已重新出现，请先核对。',
    )
    return main
  }
  const account = singleBoard(tree, b.peer)
  const seen = new Set<string>()
  function check(n: NativeNode) {
    requireSafe(!seen.has(n.id), '不同书签来源返回了重复的原生 ID，已暂停。')
    seen.add(n.id)
    n.children?.forEach(check)
  }
  const all = [...main, ...account]
  all.forEach(check)
  return all
}

function singleBoard(tree: NativeNode[], b: Binding): NativeNode[] {
  const { bar, other, scope } = roots(tree, b.scope)
  requireSafe(bar.id === b.bar && other.id === b.other, '书签根目录已改变，已暂停。')
  const store = other.children.find((n) => n.id === b.store)
  requireSafe(isFolder(store) && writable(store, scope), 'Yopo 存放目录已移走、删除或改变同步范围，已暂停。')
  const spaces = b.spaces.map(({ folder }) => {
    const dir = store.children.find((n) => n.id === folder)
    requireSafe(isFolder(dir) && writable(dir, scope), '空间目录已移走、删除或改变同步范围，未传播删除。')
    return dir
  })
  const managed = bar.children.filter((n) => !fixed(b, n))
  requireSafe(
    [...managed, ...spaces.filter((_, i) => b.spaces[i]?.id !== b.active)].every((n) => canManage(n, scope)),
    '条目不属于所选书签范围、受管理或网址不受支持。请核对后重试。',
  )
  const archive = store.children.find((n) => n.id === b.archive)
  requireSafe(isFolder(archive) && writable(archive, scope), '未找到可写的原生存档目录。')
  return [bar, ...spaces, archive].map(snapshotNode)
}

export function findNode(board: NativeNode[], id: string): NativeNode | undefined {
  for (const node of board) {
    if (node.id === id) return node
    if (node.children) {
      const found = findNode(node.children, id)
      if (found) return found
    }
  }
}

export function childrenOf(board: NativeNode[], id: string): NativeNode[] {
  const folder = findNode(board, id)
  requireSafe(folder?.children, '目标文件夹不存在或形成循环。')
  return folder.children
}

function siblingsOf(board: NativeNode[], id: string): NativeNode[] | undefined {
  for (const node of board) {
    if (!node.children) continue
    if (node.children.some((child) => child.id === id)) return node.children
    const nested = siblingsOf(node.children, id)
    if (nested) return nested
  }
}

export function switchPlan(board: NativeNode[], b: Binding, targetId: string): Plan {
  if (b.peer && !b.accountOffline) {
    const main = b.active === targetId ? { steps: [], binding: b } : singleSwitch(board, b, targetId)
    const account =
      b.peer.active === targetId ? { steps: [], binding: b.peer } : singleSwitch(board, b.peer, targetId)
    return { steps: [...main.steps, ...account.steps], binding: { ...main.binding, peer: account.binding } }
  }
  return singleSwitch(board, b, targetId)
}

function singleSwitch(board: NativeNode[], b: Binding, targetId: string): Plan {
  const source = b.spaces.find((s) => s.id === b.active)
  const target = b.spaces.find((s) => s.id === targetId)
  requireSafe(source && target && source !== target, '请选择其他已绑定空间。')
  requireSafe(!childrenOf(board, source.folder).length, '当前空间存放目录存在额外条目，请先核对。')
  const shared = publicRoots(b)
  const movingOut = childrenOf(board, b.bar).filter((n) => !fixed(b, n) && !shared.has(n.id))
  const movingIn = childrenOf(board, target.folder)
  return {
    steps: [
      // Retire overflow entries first so the visible toolbar doesn't scroll
      // through the entire space. Prepending restores the original order.
      ...movingOut.reverse().map((n): Step => ({ kind: 'move', id: n.id, parent: source.folder, index: 0 })),
      ...movingIn.map((n): Step => ({ kind: 'move', id: n.id, parent: b.bar })),
    ],
    binding: { ...b, active: targetId },
  }
}

// Old journals and ordinary projections append. New switch-out moves prepend.
export function simulate(board: NativeNode[], step: Step): void {
  if (step.kind === 'edit') {
    const node = findNode(board, step.id)
    requireSafe(node, '待编辑条目缺失。')
    Object.assign(node, step.fields)
    return
  }
  let node: NativeNode | undefined
  if (step.kind === 'create') {
    node = step.fields.url
      ? { id: step.id, title: step.fields.title, url: step.fields.url }
      : { id: step.id, title: step.fields.title, children: [] }
  } else {
    requireSafe(step.kind === 'move', '不支持的书签操作。')
    const siblings = siblingsOf(board, step.id)
    requireSafe(siblings, '待移动条目缺失。')
    node = siblings.splice(
      siblings.findIndex((n) => n.id === step.id),
      1,
    )[0]
    requireSafe(node, '待移动条目缺失。')
  }
  const children = childrenOf(board, step.parent)
  if (step.kind === 'move' && step.index === 0) children.unshift(node)
  else children.push(node)
}

// storage.local may reorder object properties while preserving array order.
export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const keys = Object.keys(a)
  return (
    Array.isArray(a) === Array.isArray(b) &&
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && equal(Reflect.get(a, k), Reflect.get(b, k)))
  )
}

export interface ResumeContext {
  read(): Promise<NativeNode[]>
  api: BookmarksApi
  persist(progress: Progress): Promise<void>
  commit(binding: Binding, board: NativeNode[]): Promise<void>
}

type Move = Extract<Step, { kind: 'move' }>
const changed = '书签在执行期间发生变化。已暂停并保留切换前快照，请核对后重试。'

function moveDestination(step: Move) {
  return step.index === 0 ? { parentId: step.parent, index: 0 } : { parentId: step.parent }
}

// A full tree read between every pair of moves serializes the entire library
// hundreds of times. For a large switch, verify the exact node, its current
// parent, destination and store before each move, plus the board at every
// checkpoint. Never move a node another action just dragged out of this group.
async function moveBatch(
  job: Job & Progress,
  expected: NativeNode[],
  { read, api, persist, commit }: ResumeContext,
) {
  const { steps, binding, batchSize } = job
  requireSafe(
    job.type === 'switch' &&
      steps.every((step) => step.kind === 'move') &&
      api.get &&
      batchSize &&
      Number.isSafeInteger(batchSize) &&
      batchSize > 0 &&
      batchSize <= 64,
    '无法核对切换任务的进度，请检查扩展版本和备份。',
  )
  const sides = binding.peer && !binding.accountOffline ? [binding, binding.peer] : [binding]
  const batchEnd = (start: number) => {
    let end = start
    // A change of direction or native store always forces a new checkpoint.
    while (end < steps.length && end < start + batchSize && steps[end]!.parent === steps[start]!.parent) end++
    return end
  }
  let done = job.done
  for (const step of steps.slice(0, done)) simulate(expected, step)
  const actual = await read()
  const limit = batchEnd(done)
  // After a crash, accept only a full board matching one exact prefix of
  // the in-flight batch. Persist that prefix before starting any more work.
  while (!equal(actual, expected)) {
    requireSafe(done < limit, changed)
    simulate(expected, steps[done++]!)
  }
  if (done !== job.done) await persist({ done, created: {} })

  while (done < steps.length) {
    const end = batchEnd(done)
    const destination = steps[done]!.parent
    const side = sides.find((s) => s.bar === destination || s.spaces.some((p) => p.folder === destination))
    requireSafe(side, changed)
    const entering = destination === side.bar
    const targetFolder = side.spaces.find((s) => s.id === side.active)?.folder
    requireSafe(targetFolder && destination !== targetFolder, changed)
    const from = entering ? targetFolder : side.bar
    const scope = side.scope ?? 'local'
    const siblings = childrenOf(expected, from)
    for (; done < end; done++) {
      const step = steps[done]!
      const position = siblings.findIndex((n) => n.id === step.id)
      const node = siblings[position]
      requireSafe(node && (entering ? step.index === undefined : step.index === 0), changed)
      const nodes = await api.get([step.id, from, destination, side.store])
      const item = nodes.find((n) => n.id === step.id)
      const bar = nodes.find((n) => n.id === side.bar)
      const folder = nodes.find((n) => n.id === (entering ? from : destination))
      const store = nodes.find((n) => n.id === side.store)
      requireSafe(
        item &&
          bar &&
          folder &&
          store &&
          store.parentId === side.other &&
          folder.parentId === side.store &&
          item.parentId === from &&
          item.index === position &&
          item.title === node.title &&
          item.url === node.url &&
          [item, bar, folder, store].every((n) => writable(n, scope)),
        changed,
      )
      await api.move(step.id, moveDestination(step))
      simulate(expected, step)
    }
    requireSafe(equal(await read(), expected), changed)
    if (done < steps.length) await persist({ done, created: {} })
  }
  await commit(binding, expected)
}

// Intent is durable before the browser call. Legacy and projection journals
// can be at most one step ahead. A switch with a batch size records its bound.
export async function resume(
  job: Job & Progress,
  { read, api, persist, commit }: ResumeContext,
): Promise<void> {
  requireSafe(
    Number.isSafeInteger(job.done) &&
      job.done >= 0 &&
      job.done <= job.steps.length &&
      job.created &&
      typeof job.created === 'object',
    '恢复进度无效，已暂停。',
  )
  requireSafe(
    (job.type !== 'switch' && job.type !== 'repair') ||
      (Object.keys(job.created).length === 0 &&
        job.steps.every((s) => s.kind === 'move' && (s.index === undefined || s.index === 0))),
    '切换任务仅支持移动。',
  )
  const expected = structuredClone(job.before)
  // Check persisted plans too: a corrupt or stale journal must never direct
  // Chrome to move between the device and a Google account.
  const owner = new Map<string, Scope>()
  if (job.binding.peer) {
    const cut = job.binding.spaces.length + (job.type === 'repair' ? 3 : 2)
    requireSafe(expected.length === cut * (job.binding.accountOffline ? 1 : 2), '事务的书签来源数量已改变。')
    function mark(n: NativeNode, scope: Scope) {
      requireSafe(!owner.has(n.id), '事务中出现重复的书签 ID。')
      owner.set(n.id, scope)
      n.children?.forEach((c) => mark(c, scope))
    }
    expected.forEach((n, i) => mark(n, i < cut ? 'local' : 'account'))
    for (const step of job.steps) {
      if (step.kind === 'create') {
        const scope = owner.get(step.parent)
        requireSafe(scope && !owner.has(step.id), '新增节点的书签来源无效。')
        owner.set(step.id, scope)
      } else {
        requireSafe(
          owner.has(step.id) && (step.kind === 'edit' || owner.get(step.id) === owner.get(step.parent)),
          '禁止跨本机和账户目录移动书签。',
        )
      }
    }
  }
  if (job.batchSize !== undefined) return moveBatch(job, expected, { read, api, persist, commit })
  const actualId = (id: string): string => (Object.hasOwn(job.created, id) ? (job.created[id] ?? id) : id)
  const materialize = (step: Step): Step =>
    step.kind === 'edit'
      ? { ...step, id: actualId(step.id) }
      : { ...step, id: actualId(step.id), parent: actualId(step.parent) }
  for (const step of job.steps.slice(0, job.done)) simulate(expected, materialize(step))
  for (const raw of job.steps.slice(job.done)) {
    const step = materialize(raw)
    const actual = await read()
    if (equal(actual, expected)) {
      if (step.kind === 'move') await api.move(step.id, moveDestination(step))
      else if (step.kind === 'edit') await api.update(step.id, step.fields)
      else if (step.kind === 'create') {
        const result = await api.create({ parentId: step.parent, ...step.fields })
        job.created[raw.id] = result.id
        step.id = result.id
      } else throw new Error('未知的书签操作。')
      simulate(expected, step)
    } else {
      // An interrupted create has no trusted ID. Never guess from title or URL.
      requireSafe(step.kind !== 'create', changed)
      simulate(expected, step)
      requireSafe(equal(actual, expected), changed)
    }
    job.done++
    await persist({ done: job.done, created: job.created })
  }
  requireSafe(equal(await read(), expected), changed)
  const binding = structuredClone(job.binding)
  for (const source of binding.peer && !binding.accountOffline ? [binding, binding.peer] : [binding]) {
    for (const link of source.links) link.native = actualId(link.native)
  }
  await commit(binding, expected)
}
