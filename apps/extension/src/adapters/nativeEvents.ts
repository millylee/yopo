import type { Binding, NativeNode, PrivateIndex, SourceSnapshot } from '@yopo/bookmark-core'

export const quietMs = 1200
export const importRecoveryMs = 60_000

/** Only IDs and timing cross a worker restart. Browser URLs stay in the original store. */
export interface NativeInput {
  clientId: string
  changedAt: number
  importing: boolean
  protectedIds: string[]
}

type Context = { binding?: Binding; privateIndex?: PrivateIndex; sourceSnapshot?: SourceSnapshot }
interface Hooks {
  read(): Promise<Context & { nativeInput?: NativeInput }>
  write(value: NativeInput | null): Promise<void>
  schedule(): void
}

export class InputBusy extends Error {}
type Mode = 'auto' | 'command' | 'confirm' | 'sync'
const changing = '书签仍在变化，请稍后再试。'
const importing = '浏览器正在导入书签，导入结束后会自动同步。'
const abandoned = '未收到书签导入完成通知。请核对导入已结束，再点「立即同步」或「继续」。'

// The queue serializes commands, not native callbacks. A generation check
// immediately before capture also protects an earlier sync still waiting on I/O.
export class NativeEvents {
  readonly ready: Promise<void>
  private hooks: Hooks
  private context: Context = {}
  private privateIds = new Set<string>()
  private internal = new Set<string>()
  private fresh = new Set<string>()
  private tentative = new Set<string>()
  private protectedIds = new Set<string>()
  private generation = 0
  private consuming = 0
  private changedAt = 0
  private until = 0
  private inImport = false
  private timer?: ReturnType<typeof setTimeout>
  private buffered: (() => void)[] | null = []
  private saving?: Promise<void>
  private dirty = false
  private writtenAt = 0
  private failed = false

  constructor(hooks: Hooks) {
    this.hooks = hooks
    this.ready = hooks.read().then(({ nativeInput, ...context }) => {
      this.refresh(context)
      if (nativeInput && nativeInput.clientId === context.binding?.clientId) {
        this.protectedIds = new Set(nativeInput.protectedIds)
        this.inImport = nativeInput.importing
        this.changedAt = nativeInput.changedAt
        if (this.changedAt) {
          // Require a fresh quiet interval even if the worker died mid-burst.
          this.until = Date.now() + quietMs
          this.arm()
        }
      }
      const buffered = this.buffered!
      this.buffered = null
      for (const apply of buffered) apply()
    })
  }

  private refresh(context: Context) {
    if (this.context.binding?.clientId !== context.binding?.clientId) {
      this.protectedIds.clear()
      this.fresh.clear()
      this.tentative.clear()
      this.changedAt = this.until = 0
      this.inImport = false
      clearTimeout(this.timer)
    }
    this.context = context
    const { binding: b, privateIndex, sourceSnapshot } = context
    const ids = this.privateIds
    ids.clear()
    this.internal.clear()
    if (!b) return
    if (
      privateIndex?.clientId === b.clientId &&
      privateIndex.bar === b.bar &&
      privateIndex.archive === b.archive
    )
      for (const id of privateIndex.ids) ids.add(id)
    const visit = (n: NativeNode) => {
      ids.add(n.id)
      n.children?.forEach(visit)
    }
    for (const side of b.peer ? [b, b.peer] : [b]) {
      ids.add(side.archive)
      this.internal.add(side.store)
      for (const space of side.spaces) if (space.id === side.active) this.internal.add(space.folder)
      for (const id of side.fixed) ids.add(id)
      if (!b.peer || sourceSnapshot?.clientId !== b.clientId) continue
      const snapshot = side === b ? sourceSnapshot.local : sourceSnapshot.account
      for (const root of snapshot) {
        if (root.id === side.archive) visit(root)
        if (root.id === side.bar) root.children?.filter((n) => ids.has(n.id)).forEach(visit)
      }
    }
    for (const link of [...b.links, ...(b.peer?.links ?? [])]) {
      ids.delete(link.native)
      this.protectedIds.delete(link.native)
      this.tentative.delete(link.native)
    }
  }

  sourceChanged(changes: Record<string, { newValue?: unknown }>) {
    if (!['binding', 'privateIndex', 'sourceSnapshot'].some((key) => key in changes)) return
    this.apply(() => {
      const context: Context = { ...this.context }
      for (const key of ['binding', 'privateIndex', 'sourceSnapshot'] as const)
        if (key in changes) Object.assign(context, { [key]: changes[key]?.newValue })
      this.refresh(context)
    })
  }

  private apply(work: () => void) {
    if (this.buffered) this.buffered.push(work)
    else work()
  }

  private save() {
    this.dirty = true
    if (this.saving) return
    this.saving = (async () => {
      while (this.dirty) {
        this.dirty = false
        const clientId = this.context.binding?.clientId
        const value =
          clientId && (this.changedAt || this.protectedIds.size)
            ? {
                clientId,
                changedAt: this.changedAt,
                importing: this.inImport,
                protectedIds: [...this.protectedIds],
              }
            : null
        await this.hooks.write(value)
        this.failed = false
      }
    })()
      .catch(() => {
        this.failed = true
      })
      .finally(() => {
        this.saving = undefined
        if (this.dirty) this.save()
      })
  }

  private arm() {
    clearTimeout(this.timer)
    // Missing import-end notifications need user confirmation. An expired
    // deadline must not keep scheduling background retries.
    if (this.inImport && Date.now() - this.changedAt >= importRecoveryMs) return
    const due = this.inImport ? this.changedAt + importRecoveryMs : this.until
    this.timer = setTimeout(() => this.hooks.schedule(), Math.max(0, due - Date.now()))
  }

  private touch(forceWrite = false) {
    if (!this.context.binding && !this.inImport) return
    const now = Date.now()
    const first = this.changedAt === 0
    this.generation++
    this.changedAt = now
    this.until = now + quietMs
    this.arm()
    // Coalesce update storms, but journal import transitions and new private
    // origins immediately. A restart always waits for a full quiet interval.
    if (first || forceWrite || now - this.writtenAt >= quietMs) {
      this.writtenAt = now
      this.save()
    }
  }

  importBegan() {
    this.apply(() => {
      this.inImport = true
      this.touch(true)
    })
  }

  importEnded() {
    this.apply(() => {
      this.inImport = false
      this.touch(true)
      if (!this.context.binding) clearTimeout(this.timer)
    })
  }

  change() {
    this.apply(() => this.touch())
  }

  removed(id: string) {
    this.apply(() => {
      this.fresh.delete(id)
      this.tentative.delete(id)
      this.touch(this.protectedIds.delete(id))
    })
  }

  created(id: string, parentId?: string) {
    this.placed(id, parentId, undefined, true)
  }

  placed(id: string, parentId?: string, oldParentId?: string, created = false) {
    this.apply(() => {
      if (!this.context.binding) return
      // A Ctrl+D default in Yopo or the active storage folder can be
      // corrected within this burst. Never infer creation from an unknown ID.
      if (Date.now() >= this.until) {
        this.fresh.clear()
        this.tentative.clear()
      }
      if (created) this.fresh.add(id)
      // The previous snapshot may not yet know a new private subfolder. Track
      // the old AND new parent while it and its children move in the same burst.
      const isPrivate = (value?: string) =>
        !!value &&
        (this.privateIds.has(value) || (this.protectedIds.has(value) && !this.tentative.has(value)))
      const isInternal = (value?: string) =>
        !!value && (this.internal.has(value) || this.tentative.has(value))
      const previous = this.protectedIds.has(id)
      if (isPrivate(parentId) || isPrivate(oldParentId) || isPrivate(id)) {
        this.protectedIds.add(id)
        this.tentative.delete(id)
      } else if (isInternal(parentId) || isInternal(oldParentId)) {
        this.protectedIds.add(id)
        if (this.fresh.has(id)) this.tentative.add(id)
      }
      this.touch(!previous && this.protectedIds.has(id))
    })
  }

  get importNotice(): string | undefined {
    if (!this.inImport) return
    return Date.now() - this.changedAt >= importRecoveryMs ? abandoned : importing
  }

  get pending() {
    return this.changedAt !== 0
  }

  /** Called inside the existing serialized command queue before any sync path. */
  async begin(mode: Mode) {
    await this.ready
    if (this.inImport) {
      if (mode !== 'sync' || Date.now() - this.changedAt < importRecoveryMs)
        throw new InputBusy(this.importNotice)
      // No time-based automatic unlock: only an explicit sync may acknowledge a
      // lost onImportEnded after a long period without another bookmark event.
      this.inImport = false
      this.save()
    }
    if (mode === 'command' && this.until > Date.now()) {
      await new Promise((resolve) => setTimeout(resolve, this.until - Date.now()))
    }
    if (this.inImport || ((mode === 'auto' || mode === 'command') && this.until > Date.now())) {
      this.arm()
      throw new InputBusy(this.importNotice ?? changing)
    }
    this.consuming = this.generation
  }

  async beforeCapture(tree: NativeNode[], binding: Binding) {
    if (this.saving) await this.saving
    if (this.inImport || this.consuming !== this.generation)
      throw new InputBusy(this.importNotice ?? changing)
    if (this.failed) {
      this.save()
      throw new Error('无法保存书签事件。同步已停止，请检查扩展存储空间。')
    }
    if (!this.protectedIds.size) return
    const roots = new Set<string>()
    const fixed = new Set<string>()
    const mapped = new Set<string>()
    for (const side of binding.peer ? [binding, binding.peer] : [binding]) {
      roots.add(side.bar)
      for (const s of side.spaces) if (s.id !== side.active) roots.add(s.folder)
      for (const id of side.fixed) fixed.add(id)
      for (const link of side.links) mapped.add(link.native)
    }
    const walk = (n: NativeNode, managed = false) => {
      if (managed && fixed.has(n.id)) return
      if (managed && this.protectedIds.has(n.id) && !this.tentative.has(n.id) && !mapped.has(n.id)) {
        throw new Error('检测到旧固定项或本机存档中的书签被拖入托管区域。未上传，请先移回原目录并同步。')
      }
      const inside = managed || roots.has(n.id)
      for (const child of n.children ?? []) walk(child, inside)
    }
    for (const node of tree) walk(node)
  }

  complete() {
    if (this.inImport || !this.changedAt || this.consuming !== this.generation) return
    clearTimeout(this.timer)
    this.changedAt = this.until = 0
    this.fresh.clear()
    this.tentative.clear()
    // Once the core snapshot covers these IDs it can protect them on its own.
    for (const id of this.privateIds) this.protectedIds.delete(id)
    this.save()
  }
}
