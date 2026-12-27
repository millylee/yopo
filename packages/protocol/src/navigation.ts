import { isObject } from './guards.ts'

/** Metadata never includes image bytes. Keys refer to the current local thumbnail. */
export interface NavItem {
  id: string
  description?: string
  icon?: string
  cover?: string
  preview?: boolean
  autoIcon?: boolean
}

export interface NavPin {
  spaceId: string
  id: string
  rank: number
}

export interface NavigationResult {
  ok: true
  navigationRevision: number
}

export interface NavigationMeta extends NavigationResult {
  revision: number
  items: NavItem[]
  pins: NavPin[]
}

export interface NavImageRequest {
  id: string
  kind: 'icon' | 'cover'
  key: string
}

export interface NavImage extends NavImageRequest {
  data: string
}

export interface NavigationImages {
  ok: true
  images: NavImage[]
}

interface NavigationWrite {
  revision: number
  navigationRevision: number
}

/** Omitted fields are unchanged. Send null to reset, or an empty description to clear it. */
export interface NavigationSave extends NavigationWrite {
  action: 'navigationSave'
  id: string
  description?: string
  preview?: boolean | null
  icon?: string | null
  cover?: string | null
  pin?: { spaceId: string; rank: number | null }
}

export interface NavigationClearCache extends NavigationWrite {
  action: 'navigationClearCache'
}

export type NavigationCommand =
  | NavigationTransfer
  | NavigationSite
  | { action: 'navigationMeta' }
  | { action: 'navigationImages'; images: NavImageRequest[] }
  | NavigationSave
  | NavigationClearCache

export interface NavigationTransfer extends NavigationWrite {
  action: 'navigationTransfer'
  mode: 'export' | 'import' | 'upload' | 'download'
  spaceId: string
  screenshots: boolean
  archive?: Record<string, unknown>
  confirmed?: true
  token?: string
}

export interface NavigationTransferResult extends NavigationResult {
  cards: number
  pins: number
  images: number
  skipped: number
  conflicts: number
  removed: number
  token?: string
  archive?: Record<string, unknown>
}

export interface NavigationSite {
  action: 'navigationSite'
  revision: number
  id: string
  kind: 'icon' | 'page'
  confirmed: true
}

export interface NavigationSiteResult extends NavigationResult {
  status: 'ok' | 'skipped' | 'failed'
  description?: string
  cover?: string
}

export interface NavigationOffline {
  action: 'navigationOffline'
  revision: number
  ids: string[]
  wake: false
}

export interface OfflineItem {
  id: string
  url: string
  spaceId: string
  description?: string
  icon?: string
}

export interface NavigationOfflineResult extends NavigationResult {
  items: OfflineItem[]
}

export interface NavigationCapture extends NavigationWrite {
  action: 'navigationCapture'
  id: string
  spaceId: string
  url: string
  cover: string
  wake: false
}

function revision(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
}

function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function imageKey(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

function description(value: unknown) {
  return value === undefined || (typeof value === 'string' && value.length <= 480 && [...value].length <= 240)
}

export function isNavigationResult(value: unknown): value is NavigationResult {
  return isObject(value) && value.ok === true && revision(value.navigationRevision) && !('status' in value)
}

export function isNavigationMeta(value: unknown): value is NavigationMeta {
  if (!isObject(value) || !isNavigationResult(value) || !revision(value.revision) ||
    !Array.isArray(value.items) || !Array.isArray(value.pins)) return false
  const items = new Set<string>()
  for (const item of value.items) {
    if (!isObject(item) || !id(item.id) || items.has(item.id) || !description(item.description) ||
      (item.icon !== undefined && !imageKey(item.icon)) || (item.cover !== undefined && !imageKey(item.cover)) ||
      (item.preview !== undefined && typeof item.preview !== 'boolean') ||
      (item.autoIcon !== undefined && typeof item.autoIcon !== 'boolean')) return false
    items.add(item.id)
  }
  const pins = new Set<string>()
  for (const pin of value.pins) {
    if (!isObject(pin) || !id(pin.id) || !id(pin.spaceId) || !Number.isFinite(pin.rank)) return false
    const key = JSON.stringify([pin.spaceId, pin.id])
    if (pins.has(key)) return false
    pins.add(key)
  }
  return true
}

function isImageRequest(value: unknown): value is NavImageRequest {
  return isObject(value) && id(value.id) && (value.kind === 'icon' || value.kind === 'cover') && imageKey(value.key)
}

export function isNavImageBatch(images: unknown): images is NavImageRequest[] {
  return Array.isArray(images) && images.length > 0 && images.length <= 8 && images.every(isImageRequest)
}

// The daemon decodes and re-encodes images. Never hand a remote URL or SVG to a renderer.
function imageData(value: unknown, upload: boolean) {
  if (typeof value !== 'string' || value.length > (upload ? 5_592_431 : 133_360)) return false
  const header = /^data:image\/(png|jpeg|webp);base64,/.exec(value)
  if (!header || (!upload && header[1] === 'webp')) return false
  const data = value.slice(header[0].length)
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return data.length % 4 === 0 && data.length / 4 * 3 - padding <= (upload ? 4 * 1024 * 1024 : 100_000) &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(data)
}

export function isNavigationImages(requests: NavImageRequest[], value: unknown): value is NavigationImages {
  if (!isNavImageBatch(requests) || !isObject(value) || value.ok !== true || !Array.isArray(value.images)) return false
  const tuple = ({ id, kind, key }: NavImageRequest) => JSON.stringify([id, kind, key])
  // Stale keys may be omitted. Every returned tuple must be requested, at most once.
  const expected = new Set(requests.map(tuple))
  return value.images.every(row => isObject(row) && isImageRequest(row) &&
    expected.delete(tuple(row)) && imageData(row.data, false))
}

export function isNavigationWrite(value: unknown): value is NavigationSave | NavigationClearCache {
  if (!isObject(value) || !revision(value.revision) || !revision(value.navigationRevision)) return false
  if (value.action === 'navigationClearCache') return true
  return value.action === 'navigationSave' && id(value.id) && description(value.description) &&
    (value.preview == null || typeof value.preview === 'boolean') &&
    (value.icon == null || imageData(value.icon, true)) && (value.cover == null || imageData(value.cover, true)) &&
    (value.pin === undefined || (isObject(value.pin) && id(value.pin.spaceId) &&
      (value.pin.rank === null || Number.isFinite(value.pin.rank))))
}

export function isNavigationSite(value: unknown): value is NavigationSite {
  return isObject(value) && value.action === 'navigationSite' && value.confirmed === true &&
    revision(value.revision) && id(value.id) && (value.kind === 'icon' || value.kind === 'page')
}

export function isNavigationSiteResult(value: unknown): value is NavigationSiteResult {
  return isObject(value) && value.ok === true && revision(value.navigationRevision) &&
    (value.status === 'ok' || value.status === 'skipped' || value.status === 'failed') &&
    description(value.description) && (value.cover === undefined || imageData(value.cover, false))
}

export function isNavigationOffline(value: unknown): value is NavigationOffline {
  return isObject(value) && value.action === 'navigationOffline' && value.wake === false &&
    revision(value.revision) && Array.isArray(value.ids) && value.ids.length > 0 &&
    value.ids.length <= 8 && value.ids.every(id) && new Set(value.ids).size === value.ids.length
}

export function isOfflineItem(value: unknown): value is OfflineItem {
  return isObject(value) && id(value.id) && id(value.spaceId) && typeof value.url === 'string' &&
    description(value.description) && (value.icon === undefined || imageData(value.icon, false))
}

export function isNavigationOfflineResult(cmd: NavigationOffline, value: unknown): value is NavigationOfflineResult {
  const expected = new Set(cmd.ids)
  return isObject(value) && isNavigationResult(value) && Array.isArray(value.items) &&
    value.items.every(row => isOfflineItem(row) && expected.delete(row.id))
}

export function isNavigationCapture(value: unknown): value is NavigationCapture {
  return isObject(value) && value.action === 'navigationCapture' && value.wake === false &&
    revision(value.revision) && revision(value.navigationRevision) && id(value.id) && id(value.spaceId) &&
    typeof value.url === 'string' && /^https?:\/\/[^\s/@?#\\]+(?:[/?#]|$)/i.test(value.url) && imageData(value.cover, true)
}

export function isNavigationTransfer(value: unknown): value is NavigationTransfer {
  if (!isObject(value) || value.action !== 'navigationTransfer' || !id(value.spaceId) ||
      !revision(value.revision) || !revision(value.navigationRevision) || typeof value.screenshots !== 'boolean' ||
      !['export','import','upload','download'].some(mode => mode === value.mode)) return false
  if (value.mode === 'import' ? !isObject(value.archive) : value.archive !== undefined) return false
  if (value.confirmed === undefined) return value.token === undefined
  return value.mode !== 'export' && value.confirmed === true && imageKey(value.token)
}

export function isNavigationTransferResult(cmd: NavigationTransfer, value: unknown): value is NavigationTransferResult {
  if (!isObject(value) || !isNavigationResult(value) ||
      ![value.cards,value.pins,value.images,value.skipped,value.conflicts,value.removed].every(revision)) return false
  if (cmd.mode === 'export') return isObject(value.archive) && value.token === undefined
  return value.archive === undefined && (cmd.confirmed ? value.token === undefined : imageKey(value.token))
}
