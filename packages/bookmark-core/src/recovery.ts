import {
  isObject,
  isRemoteState,
  type ProfileState,
  type RecoveryPreview,
  type RecoveryRequest,
  type RecoveryResult,
} from '@yopo/protocol'
import { NativeRejection, type NativeClient } from '@yopo/sdk'
import type { Binding, BookmarksApi, BridgeOptions, Link, NativeNode, RemoteState, StorageApi, StorageState } from './types.ts'
import { boardFrom, canManage, childrenOf, equal, findNode, requireSafe, safeUrl } from './tree.ts'
import { collect, projection } from './reconcile.ts'
import { snapshotSources } from './sources.ts'
import { guardCapture, snapshotPrivate } from './privacy.ts'
import { rememberLocations, reviewContext } from './nativeReview.ts'
import { locateBinding } from './bindingLookup.ts'

interface ProfileFile {
  format: 'yopo-native-v1'
  extensionId: string
  fingerprint: string
  binding: Binding
  before: NativeNode[]
  revision: number
  exportedAt: number
  paused: true
}

interface Addition {
  id: string
  parent: string
  index: number
  title: string
  url?: string
}

export interface RecoveryPlan {
  preview: RecoveryPreview
  binding: Binding
  fingerprint: string
  before: NativeNode[]
  additions: Addition[]
  revision: number
  reused?: Link[]
}

const keys = [
  'binding',
  'paused',
  'restorePreview',
  'restoreBackup',
  'relinkPending',
  'restoreJob',
  'restoreProgress',
  'transferJob',
  'attachJob',
  'joinJob',
  'migrationJob',
  'job',
  'progress',
  'missing',
  'outbox',
  'privateIndex',
  'sourceSnapshot',
  'misplacedIndex',
  'revision',
  'nativeInput',
  'initialBackup',
  'migrationBackup',
  'sourceBackup',
]
const stale = '原生书签或服务版本已变化，请重新预览。'
const unsafe = '原生目录、来源或绑定身份不一致。请确认使用的是原浏览器配置文件。'
const dirty = '请先完成待处理任务和离线同步，再暂停扩展进行操作。'
const reviewAgain = '找回绑定后书签已变化。请在「恢复与迁移」重新核对首次同步。'
const invalid = '无法识别这份书签备份。请使用 Yopo 原生备份 JSON。'
const sides = (b: Binding) => (b.peer ? [b, b.peer] : [b])
const digest = async (value: unknown) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))),
    (x) => x.toString(16).padStart(2, '0'),
  ).join('')

function pending(s: StorageState) {
  return Boolean(
    s.outbox?.length ||
      s.job ||
      s.progress ||
      s.transferJob ||
      s.attachJob ||
      s.joinJob ||
      s.migrationJob ||
      s.restoreJob ||
      s.restoreProgress,
  )
}

function matchesLayout(a: Binding, b: Binding) {
  return (
    sides(a).length === sides(b).length &&
    sides(a).every((side, i) => {
      const other = sides(b)[i]!
      return (
        side.clientId === other.clientId &&
        side.scope === other.scope &&
        side.bar === other.bar &&
        side.other === other.other &&
        side.store === other.store &&
        side.archive === other.archive &&
        side.active === other.active &&
        equal(
          side.spaces.map((s) => [s.id, s.folder]),
          other.spaces.map((s) => [s.id, s.folder]),
        )
      )
    })
  )
}

function validateBinding(raw: unknown): asserts raw is Binding {
  requireSafe(isObject(raw), invalid)
  const b = raw as unknown as Binding
  requireSafe(
    !b.accountOffline &&
      !b.peer?.peer &&
      typeof b.clientId === 'string' &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(b.clientId),
    invalid,
  )
  const ids = new Set<string>()
  const logical = new Set<string>()
  for (const side of sides(b)) {
    requireSafe(
      side &&
        side.clientId === b.clientId &&
        side.active === b.active &&
        ['local', 'account', 'firefox'].includes(side.scope ?? 'local') &&
        Array.isArray(side.spaces) &&
        side.spaces.length > 0 &&
        side.spaces.length <= 256 &&
        Array.isArray(side.fixed) &&
        Array.isArray(side.links) &&
        side.spaces.every(
          (s) =>
            isObject(s) &&
            typeof s.folder === 'string' &&
            typeof s.id === 'string' &&
            typeof s.name === 'string',
        ) &&
        side.spaces.some((s) => s.id === side.active) &&
        new Set(side.spaces.map((s) => s.id)).size === side.spaces.length &&
        side.links.every((l) => isObject(l) && isObject(l.node)) &&
        isRemoteState({ spaces: side.spaces, revision: 0, nodes: side.links.map((l) => l.node) }),
      invalid,
    )
    for (const id of [
      side.bar,
      side.other,
      side.store,
      side.archive,
      ...side.spaces.map((s) => s.folder),
      ...side.fixed,
      ...side.links.map((l) => l.native),
    ]) {
      requireSafe(typeof id === 'string' && id.length > 0 && id.length <= 256 && !ids.has(id), invalid)
      ids.add(id)
    }
    for (const l of side.links) {
      requireSafe(!logical.has(l.node.id) && l.node.deletedAt === null, invalid)
      logical.add(l.node.id)
    }
  }
}

function parseFile(text: string, current?: Binding) {
  requireSafe(typeof text === 'string' && text.length <= 32 * 1024 * 1024, invalid)
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(invalid)
  }
  requireSafe(isObject(data), invalid)
  if (data.format === 'yopo-native-v1') {
    requireSafe(
      data.paused === true &&
        typeof data.extensionId === 'string' &&
        typeof data.fingerprint === 'string' &&
        Array.isArray(data.before) &&
        Number.isSafeInteger(data.revision),
      invalid,
    )
    validateBinding(data.binding)
    return data as unknown as ProfileFile
  }
  // Older popup exports contain multiple checkpoints. Accept only a complete
  // checkpoint for this exact binding. Never install a legacy job or queue.
  requireSafe(current, '迁移需要原扩展暂停后生成的完整备份。旧版 JSON 仅用于原绑定恢复。')
  for (const raw of [data.backup, data.switchBackup, data.projectionBackup, data.transferBackup, data]) {
    if (!isObject(raw) || !Array.isArray(raw.before) || !isObject(raw.binding) || !raw.binding.store) continue
    validateBinding(raw.binding)
    if (matchesLayout(raw.binding, current))
      return {
        binding: raw.binding,
        before: raw.before,
        extensionId: '',
        fingerprint: '',
        paused: true,
        revision: 0,
        exportedAt: 0,
        format: 'legacy',
      } as const
  }
  throw new Error('此文件没有与当前空间完全匹配的原生快照。请检查切换前备份或使用完整备份。')
}

// Identity uses the original management roots and their creation times, not
// URL similarity. A separate new profile gets a different store incarnation.
async function fingerprint(api: BookmarksApi, b: Binding) {
  if (!api.get) return ''
  const ids = sides(b).flatMap((s) => [s.store, s.archive, ...s.spaces.map((p) => p.folder)])
  const nodes = (await api.get([ids[0]!, ...ids.slice(1)])) as (NativeNode & { dateAdded?: number })[]
  const values = ids.map((id) => nodes.find((n) => n.id === id)?.dateAdded)
  if (!values.every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)) return ''
  return digest([ids, values])
}

function indexTree(tree: NativeNode[]) {
  const map = new Map<string, NativeNode>()
  function visit(n: NativeNode, depth: number) {
    requireSafe(
      depth <= 134 &&
        map.size < 100_000 &&
        isObject(n) &&
        typeof n.id === 'string' &&
        n.id.length > 0 &&
        !map.has(n.id) &&
        typeof n.title === 'string' &&
        (n.children === undefined || Array.isArray(n.children)) &&
        (n.url === undefined || (typeof n.url === 'string' && n.children === undefined)),
      invalid,
    )
    map.set(n.id, n)
    n.children?.forEach((c) => visit(c, depth + 1))
  }
  for (const node of tree) visit(node, 0)
  return map
}

function validatePosition(tree: NativeNode[], b: Binding) {
  for (const side of sides(b)) {
    const store = childrenOf(tree, side.store)
    requireSafe(
      store.length === side.spaces.length + 1 &&
        side.spaces.every((s) => store.some((n) => n.id === s.folder)) &&
        store.some((n) => n.id === side.archive),
      '管理目录中有未核对的条目，请先完成误存处理。',
    )
    requireSafe(
      !childrenOf(tree, side.spaces.find((s) => s.id === side.active)!.folder).length,
      '当前空间的存放目录有待核对条目，请先处理。',
    )
  }
}

function checkTarget(tree: NativeNode[], b: Binding, parentId: string) {
  for (const side of sides(b)) {
    for (const id of [side.bar, side.archive, ...side.spaces.map((s) => s.folder)]) {
      const root = findNode(tree, id)
      const parent = root && findNode([root], parentId)
      if (parent) {
        requireSafe(parent.children && canManage({ ...parent, children: [] }, side.scope), unsafe)
        return
      }
    }
  }
  throw new Error(unsafe)
}

function validateRemote(b: Binding, remote: RemoteState) {
  const rows = new Map(remote.nodes.map((n) => [n.id, n]))
  for (const side of sides(b)) {
    requireSafe(
      side.spaces.every((s) => remote.spaces.some((r) => r.id === s.id)) &&
        side.links.every((l) => equal(l.node, rows.get(l.node.id))),
      '本机服务的托管记录已经变化。请先核对服务历史快照，不会覆盖新版本。',
    )
  }
}

function matchesCapture(board: NativeNode[], b: Binding, remote: RemoteState) {
  const capture = collect(board, b)
  requireSafe(
    !('missing' in capture) &&
      !capture.changes.length &&
      sides(b).every((s, i) => equal(s.fixed, sides(capture.binding)[i]!.fixed)),
    unsafe,
  )
  requireSafe(!projection(board, b, remote).steps.length, '本机服务存在尚未落到浏览器的改动，请先核对。')
}

function compare(saved: NativeNode[], current: NativeNode[], tree: NativeNode[], preview: RecoveryPreview) {
  const old = indexTree(saved)
  const seen = indexTree(tree)
  const additions: Addition[] = []
  requireSafe(saved.length === current.length && saved.every((n, i) => n.id === current[i]?.id), unsafe)
  const conflict = (text: string) => {
    if (preview.conflicts.length < 20) preview.conflicts.push(text)
  }
  const same = (a: NativeNode, b: NativeNode) =>
    !!a.children === !!b.children && a.title === b.title && a.url === b.url
  function walk(parent: NativeNode, live: NativeNode | undefined, path: string) {
    const now = live?.children ?? []
    const surviving = now.filter((n) => old.has(n.id)).map((n) => n.id)
    const expected = (parent.children ?? []).filter((n) => seen.has(n.id)).map((n) => n.id)
    if (!equal(surviving, expected)) conflict(path + ' 中存在移动或重排，已阻止自动恢复。')
    for (const child of now) if (!old.has(child.id)) preview.counts.retained++
    let index = 0
    for (const item of parent.children ?? []) {
      const present = seen.get(item.id)
      const title = item.title || '未命名'
      if (present) {
        if (!same(item, present)) conflict(path + ' / ' + title + ' 的内容或类型已改变。')
        preview.counts.matched++
        if (item.children && present.children) walk(item, present, path + ' / ' + title)
        index++
        continue
      }
      if (!item.children && (!item.url || !safeUrl(item.url)))
        conflict(path + ' / ' + title + ' 的网址或分隔符不支持自动补回。')
      if (now.some((n) => !old.has(n.id) && same(n, item)))
        conflict(path + ' / ' + title + ' 已有相同内容的新 ID，请先核对。')
      const step: Addition = { id: item.id, parent: parent.id, index: index++, title: item.title }
      if (item.url) step.url = item.url
      additions.push(step)
      if (item.children) preview.counts.folders++
      else preview.counts.bookmarks++
      preview.additions.push({ title, path, folder: !!item.children })
      if (item.children) walk(item, undefined, path + ' / ' + title)
    }
  }
  saved.forEach((root, i) => {
    const live = current[i]!
    requireSafe(Array.isArray(root.children) && Array.isArray(live.children), unsafe)
    walk(root, live, live.title)
  })
  return additions
}

function applyStep(board: NativeNode[], step: Addition, id: string, ids: Map<string, string>) {
  const parent = ids.get(step.parent) ?? step.parent
  const children = childrenOf(board, parent)
  requireSafe(step.index >= 0 && step.index <= children.length && !findNode(board, id), stale)
  children.splice(
    step.index,
    0,
    step.url ? { id, title: step.title, url: step.url } : { id, title: step.title, children: [] },
  )
  ids.set(step.id, id)
}

function relink(b: Binding, ids: Map<string, string>) {
  const next = structuredClone(b)
  for (const side of sides(next)) {
    side.fixed = side.fixed.map((id) => ids.get(id) ?? id)
    for (const link of side.links) link.native = ids.get(link.native) ?? link.native
  }
  return next
}

// A confirmed relink stays paused until the user resumes. The browser and
// daemon may have diverged again in between. Keep the old mapping untouched
// until a revision-checked insert is acknowledged, including across restarts.
export async function resumeRelink(
  api: BookmarksApi, storage: StorageApi, client: NativeClient, beforeCapture: BridgeOptions['beforeCapture'],
) {
  const s = await storage.get(keys)
  const {binding, relinkPending: gate} = s
  const before = s.restoreBackup?.before
  requireSafe(s.paused && binding && gate && before && !s.missing?.length && !pending(s) &&
    binding.scope === 'local' && !binding.peer && !binding.accountOffline, reviewAgain)
  const read = async () => {
    const tree = await api.getTree()
    requireSafe(!tree[0]?.children?.some(n => n.syncing || n.source === 'firefox') &&
      equal(before, boardFrom(tree, binding)) && gate.fingerprint === await fingerprint(api, binding), reviewAgain)
    validatePosition(tree, binding)
    await guardCapture(storage, binding, tree, before)
    await beforeCapture?.(tree, binding)
    return tree
  }
  const tree = await read()
  let attempt = gate.attempt
  if (!attempt) {
    const verified = await locateBinding(tree, indexTree(tree), api, client, validateBinding, gate)
    requireSafe(equal(binding, verified.binding) && equal(before, verified.before) &&
      equal(gate.reused, verified.matches) && verified.remote.transferVersion === 1, reviewAgain)
    attempt = {
      after: verified.after,
      request: {
        action: 'apply', transfer: true, revision: verified.revision, id: crypto.randomUUID(),
        clientId: binding.clientId, changes: verified.changes,
      },
    }
    if (verified.changes.length) await storage.set({relinkPending: {...gate, attempt}})
  }
  const {request, after} = attempt
  requireSafe(request.transfer === true && request.clientId === binding.clientId &&
    request.changes.every(c => !c.before && c.after.deletedAt === null && c.after.spaceId === binding.active), reviewAgain)
  await read()
  if (request.changes.length) {
    try {
      const result = await client.request({...request, wake:true})
      requireSafe(result.status === 'committed', reviewAgain)
    } catch (e) {
      // A lost response may be a commit. Only a definite rejection permits
      // discarding the operation ID and creating a new plan.
      if (!(e instanceof NativeRejection)) throw e
      await storage.set({relinkPending:{fingerprint: gate.fingerprint, reused: gate.reused}})
      throw new Error(reviewAgain)
    }
  }
  const remote = await client.state()
  requireSafe(request.changes.length || remote.revision === request.revision, reviewAgain)
  validateRemote(after, remote)
  await read()
  await storage.set({binding: after, relinkPending: null, restorePreview:null})
  return { board: before, binding: after, remote }
}

export class ProfileRecovery {
  private readonly api: BookmarksApi
  private readonly storage: StorageApi
  private readonly client: NativeClient
  private readonly extensionId: string

  constructor(api: BookmarksApi, storage: StorageApi, client: NativeClient, extensionId: string) {
    this.api = api
    this.storage = storage
    this.client = client
    this.extensionId = extensionId
  }

  async status(): Promise<ProfileState> {
    const s = await this.storage.get(keys)
    return {
      kind: 'profile',
      bound: !!s.binding,
      paused: !!s.paused,
      pending: pending(s),
      ...(s.relinkPending ? {relinkPending: true} : {}),
      extensionId: this.extensionId,
      ...(s.restoreJob && s.restoreProgress
        ? { resume: { done: s.restoreProgress.created.length, total: s.restoreJob.additions.length } }
        : {}),
    }
  }

  async run(message: RecoveryRequest): Promise<RecoveryResult> {
    if (message.cmd === 'recoveryStatus') return this.status()
    const s = await this.storage.get(keys)
    if (message.cmd === 'recoveryResume') {
      requireSafe(
        message.confirmed === true && s.paused && s.restoreJob && s.restoreProgress,
        '没有可恢复的任务。',
      )
      return this.perform(s.restoreJob, s.restoreProgress)
    }
    requireSafe(!pending(s) && (!s.binding || s.paused), dirty)
    if (s.relinkPending)
      requireSafe((message.cmd === 'recoveryPreview' && 'discover' in message) ||
        (message.cmd === 'recoveryApply' && s.restorePreview?.preview.mode === 'relink'), reviewAgain)
    if (message.cmd === 'recoveryExport') {
      const b = s.binding
      requireSafe(b && !b.accountOffline && !s.missing?.length, dirty)
      const tree = await this.api.getTree()
      const board = boardFrom(tree, b)
      validatePosition(tree, b)
      const remote = await this.client.state()
      validateRemote(b, remote)
      matchesCapture(board, b, remote)
      requireSafe(!(await reviewContext(tree, { ...s, paused: false })), dirty)
      const file: ProfileFile = {
        format: 'yopo-native-v1',
        extensionId: this.extensionId,
        exportedAt: Date.now(),
        paused: true,
        fingerprint: await fingerprint(this.api, b),
        binding: b,
        before: board,
        revision: remote.revision,
      }
      return { kind: 'export', text: JSON.stringify(file, null, 2) }
    }
    if (message.cmd === 'recoveryPreview') {
      await this.storage.set({ restorePreview: null })
      if ('discover' in message) {
        requireSafe(message.discover === true, unsafe)
        const plan = await this.lookup(s)
        await this.storage.set({ restorePreview: plan })
        return plan.preview
      }
      const file = parseFile(message.text, s.binding)
      const migrating = !s.binding
      const b = s.binding ?? file.binding
      requireSafe(!b.accountOffline && matchesLayout(file.binding, b), unsafe)
      const stamp = await fingerprint(this.api, b)
      if (migrating)
        requireSafe(
          file.format === 'yopo-native-v1' &&
            file.fingerprint &&
            file.fingerprint === stamp &&
            file.extensionId &&
            file.extensionId !== this.extensionId &&
            !s.initialBackup &&
            !s.migrationBackup,
          unsafe,
        )
      if (file.fingerprint) requireSafe(file.fingerprint === stamp, unsafe)
      const tree = await this.api.getTree()
      validatePosition(tree, b)
      const board = boardFrom(tree, b)
      const remote = await this.client.state()
      validateRemote(b, remote)
      if (migrating) requireSafe(file.revision === remote.revision && equal(file.before, board), unsafe)
      const preview: RecoveryPreview = {
        kind: 'recovery',
        mode: migrating ? 'migrate' : 'recover',
        token: crypto.randomUUID(),
        sourceId: file.extensionId,
        scope: b.scope ?? 'local',
        dual: !!b.peer,
        active: b.spaces.find((s) => s.id === b.active)!.name,
        counts: { folders: 0, bookmarks: 0, matched: 0, retained: 0 },
        additions: [],
        conflicts: [],
      }
      const additions = compare(file.before, board, tree, preview)
      if (!preview.conflicts.length) {
        const expected = structuredClone(board)
        const ids = new Map<string, string>()
        for (const step of additions) {
          if (!ids.has(step.parent)) checkTarget(tree, b, step.parent)
          applyStep(expected, step, step.id, ids)
        }
        matchesCapture(expected, b, remote)
        if (!migrating && !additions.length) preview.conflicts.push('当前配置没有需要补回的条目。')
      }
      const plan: RecoveryPlan = {
        preview,
        binding: b,
        before: board,
        fingerprint: stamp,
        additions,
        revision: remote.revision,
      }
      await this.storage.set({ restorePreview: preview.conflicts.length ? null : plan })
      return preview
    }
    requireSafe(
      message.cmd === 'recoveryApply' &&
        message.confirmed === true &&
        s.restorePreview &&
        s.restorePreview.preview.token === message.token,
      stale,
    )
    const plan = s.restorePreview
    if (plan.preview.mode === 'relink') {
      requireSafe(message.previousDisabled === true, unsafe)
      return this.relink(s, plan)
    }
    const migrating = plan.preview.mode === 'migrate'
    requireSafe(
      migrating ? !s.binding && message.previousDisabled === true : equal(plan.binding, s.binding),
      unsafe,
    )
    const verify = async () => {
      const tree = await this.api.getTree()
      validatePosition(tree, plan.binding)
      requireSafe(
        equal(boardFrom(tree, plan.binding), plan.before) &&
          plan.fingerprint === (await fingerprint(this.api, plan.binding)),
        stale,
      )
      const remote = await this.client.state()
      requireSafe(remote.revision === plan.revision, stale)
      validateRemote(plan.binding, remote)
    }
    await verify()
    await this.client.request({
      action: 'backup',
      id: crypto.randomUUID(),
      wake: true,
      reason: 'switch',
      clientId: plan.binding.clientId,
      backup: { before: plan.before, binding: plan.binding },
    })
    await verify()
    const progress = { created: [], inFlight: false }
    await this.storage.set({
      restoreBackup: { before: plan.before, at: Date.now(), ...(s.binding ? { binding: s.binding } : {}) },
      restoreJob: plan,
      restoreProgress: progress,
      restorePreview: null,
      paused: true,
    })
    return this.perform(plan, progress)
  }

  private async lookup(s: StorageState): Promise<RecoveryPlan> {
    requireSafe(!s.missing?.length && !s.migrationBackup && !s.sourceBackup && !s.sourceSnapshot && !pending(s), dirty)
    if (s.relinkPending) requireSafe(s.binding && s.paused, dirty)
    else requireSafe(!s.binding && !s.initialBackup && !s.privateIndex && !s.misplacedIndex, dirty)
    const tree = await this.api.getTree()
    const {binding, before, revision, relink, matches} = await locateBinding(
      tree, indexTree(tree), this.api, this.client, validateBinding, s.relinkPending,
    )
    validatePosition(tree, binding)
    const stamp = await fingerprint(this.api, binding)
    requireSafe(stamp, unsafe)
    if (s.relinkPending) {
      requireSafe(s.relinkPending.fingerprint === stamp && equal(binding, s.binding), unsafe)
      await guardCapture(this.storage, binding, tree, before)
    }
    return {
      binding, before, revision, fingerprint: stamp, additions: [], reused: matches,
      preview: {
        kind: 'recovery', mode: 'relink', token: crypto.randomUUID(), sourceId: '',
        scope: 'local', dual: false, active: binding.spaces.find(space => space.id === binding.active)!.name,
        counts: { folders: 0, bookmarks: 0, matched: binding.links.length, retained: relink.uploads.length },
        conflicts: [], additions: [], relink,
      },
    }
  }

  // Re-check the old proof, live mapping, profile incarnation and exact additions.
  // Never import a legacy job or seed a capture during recovery. The user's
  // separate Resume action runs the regular bidirectional reconciliation.
  private async relink(s: StorageState, plan: RecoveryPlan): Promise<ProfileState> {
    const latest = await this.lookup(s)
    requireSafe(plan.fingerprint === latest.fingerprint && plan.revision === latest.revision &&
      equal(plan.binding, latest.binding) && equal(plan.before, latest.before) &&
      equal(plan.reused, latest.reused) && equal(plan.preview.relink, latest.preview.relink), stale)
    const {binding, before} = latest
    const privateIndex = await snapshotPrivate(this.storage, binding, before)
    const misplacedIndex = await rememberLocations(this.storage, binding, before, undefined,
      {type: 'repair', binding, before, steps: [], at: Date.now()})
    const state = await this.storage.get(keys)
    requireSafe(!pending(state) && equal(state.binding,s.binding) && equal(state.relinkPending,s.relinkPending) &&
      state.restorePreview?.preview.token === plan.preview.token, stale)
    const tree = await this.api.getTree()
    validatePosition(tree, binding)
    requireSafe(!tree[0]?.children?.some(n => n.syncing) && equal(boardFrom(tree, binding), before), stale)
    const at = Date.now()
    await this.storage.set({
      binding, privateIndex, misplacedIndex, paused: true, problem: null, missing: [],
      relinkPending: {fingerprint: plan.fingerprint, reused: plan.reused ?? []},
      restorePreview: null, preview: null, migrationPreview: null, movePreview: null,
      initialBackup: { at, binding, bar: before[0]! },
      restoreBackup: { at, before },
      fixedBackup: { clientId: binding.clientId, at,
        nodes: childrenOf(before, binding.bar).filter(n => binding.fixed.includes(n.id)) },
    })
    return { ...(await this.status()), migrated: true }
  }

  private async perform(
    plan: RecoveryPlan,
    progress: { created: string[]; inFlight: boolean },
  ): Promise<ProfileState> {
    const { binding: b, additions } = plan
    requireSafe(
      progress.created.length <= additions.length &&
        new Set(progress.created).size === progress.created.length,
      stale,
    )
    const remote = await this.client.state()
    requireSafe(
      plan.revision === remote.revision && plan.fingerprint === (await fingerprint(this.api, b)),
      stale,
    )
    validateRemote(b, remote)
    const expected = structuredClone(plan.before)
    const ids = new Map<string, string>()
    for (const [i, id] of progress.created.entries()) applyStep(expected, additions[i]!, id, ids)
    const read = async () => {
      const raw = await this.api.getTree()
      validatePosition(raw, b)
      return boardFrom(raw, b)
    }
    for (let i = progress.created.length; i < additions.length; i++) {
      const step = additions[i]!
      const parentId = ids.get(step.parent) ?? step.parent
      const actual = await read()
      let id: string
      if (equal(actual, expected)) {
        await this.storage.set({ restoreProgress: { ...progress, inFlight: true } })
        const raw = await this.api.getTree()
        validatePosition(raw, b)
        requireSafe(equal(boardFrom(raw, b), expected), stale)
        checkTarget(raw, b, parentId)
        const created = await this.api.create({
          parentId,
          index: step.index,
          title: step.title,
          ...(step.url ? { url: step.url } : {}),
        })
        id = created.id
        applyStep(expected, step, id, ids)
      } else {
        // A crash may occur before the browser's response is recorded.
        // Only an explicit resume can adopt the single exact in-flight step.
        const candidate = childrenOf(actual, parentId)[step.index]
        requireSafe(progress.inFlight && candidate, stale)
        id = candidate.id
        applyStep(expected, step, id, ids)
        requireSafe(equal(actual, expected), stale)
      }
      progress = { created: [...progress.created, id], inFlight: false }
      await this.storage.set({ restoreProgress: progress })
    }
    const current = await read()
    requireSafe(equal(expected, current), stale)
    const next = relink(b, ids)
    matchesCapture(current, next, remote)
    const privateIndex = next.peer ? undefined : await snapshotPrivate(this.storage, next, current)
    const misplacedIndex = await rememberLocations(this.storage, next, current, undefined, {
      type: 'repair',
      binding: next,
      before: plan.before,
      steps: [],
      at: Date.now(),
    })
    const pins = new Set(next.fixed)
    await this.storage.set({
      binding: next,
      paused: true,
      missing: [],
      problem: null,
      revision: remote.revision,
      restoreJob: null,
      restoreProgress: null,
      movePreview: null,
      preview: null,
      migrationPreview: null,
      ...(privateIndex ? { privateIndex } : {}),
      ...(misplacedIndex ? { misplacedIndex } : {}),
      ...(next.peer ? { sourceSnapshot: snapshotSources(next, current) } : {}),
      fixedBackup: {
        clientId: next.clientId,
        at: Date.now(),
        nodes: childrenOf(current, next.bar).filter((n) => pins.has(n.id)),
      },
      ...(plan.preview.mode === 'migrate'
        ? { initialBackup: { at: Date.now(), binding: next, bar: current[0]! } }
        : {}),
    })
    return { ...(await this.status()), restored: additions.length, migrated: plan.preview.mode === 'migrate' }
  }
}
