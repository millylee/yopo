import { t, setLocale, systemMessage } from './i18n.ts'
import { createWebClient } from '@yopo/sdk'
import type { NavigationSave, WebCommand, WebState } from '@yopo/protocol'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export const client = createWebClient()
export type Mutation = WebCommand | NavigationSave
const pollMs = 15_000

export function messageOf(error: unknown) {
  return error instanceof Error ? systemMessage(error.message) : t("操作未完成，请刷新后重试。")
}

function unchanged(previous: WebState | null, incoming: WebState) {
  return previous?.revision === incoming.revision &&
    previous.daemonVersion === incoming.daemonVersion &&
    previous.buildChannel === incoming.buildChannel && previous.buildId === incoming.buildId &&
    previous.desktopUpdateVersion === incoming.desktopUpdateVersion &&
    previous.navigationVersion === incoming.navigationVersion && previous.navigationRevision === incoming.navigationRevision &&
    previous.navigationTransferVersion === incoming.navigationTransferVersion &&
    previous.publicConflict === incoming.publicConflict && previous.transferVersion === incoming.transferVersion &&
    previous.retention?.days === incoming.retention?.days &&
    previous.locale === incoming.locale && previous.syncPaused === incoming.syncPaused &&
    previous.spacePrefsVersion === incoming.spacePrefsVersion && previous.checkLinksVersion === incoming.checkLinksVersion &&
    JSON.stringify(previous.spaces) === JSON.stringify(incoming.spaces) &&
    JSON.stringify(previous.defaultSync) === JSON.stringify(incoming.defaultSync) &&
    JSON.stringify(previous.sync) === JSON.stringify(incoming.sync) &&
    JSON.stringify(previous.snapshots) === JSON.stringify(incoming.snapshots)
}

export function useLibrary(paused: boolean) {
  const [data, setData] = useState<WebState | null>(null)
  const [connectionError, setConnectionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')
  const toastTimer = useRef<number | undefined>(undefined)
  const pollTimer = useRef<number | undefined>(undefined)
  const generation = useRef(0)
  const loading = useRef(false)
  const writing = useRef(false)
  const suspend = useRef(paused)
  useLayoutEffect(() => { suspend.current = paused }, [paused])

  const notify = useCallback((message: string) => {
    setToast(message)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 3400)
  }, [])

  const refresh = useCallback(async (force = false) => {
    if (!force && (loading.current || writing.current || suspend.current || document.hidden)) return false
    const ticket = ++generation.current
    loading.current = true
    try {
      const update = await client.state()
      if (ticket !== generation.current || (!force && suspend.current)) return false
      setLocale(update.locale)
      setData(previous => !force && unchanged(previous, update) ? previous : update)
      setConnectionError('')
      return true
    } catch (error) {
      if (ticket === generation.current) setConnectionError(messageOf(error))
      return false
    } finally {
      if (ticket === generation.current) loading.current = false
    }
  }, [])

  useEffect(() => {
    const poll = () => { void refresh() }
    void refresh(true)
    const interval = window.setInterval(poll, pollMs)
    document.addEventListener('visibilitychange', poll)
    return () => {
      generation.current++
      window.clearInterval(interval)
      window.clearTimeout(toastTimer.current)
      window.clearTimeout(pollTimer.current)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [refresh])

  // The HTTP response acknowledges the write. A failed follow-up read should
  // show a reconnect banner, never prompt the user to submit the same form again.
  async function submit(command: Mutation, success: string) {
    if (writing.current) throw new Error(t("正在处理上一项操作，请稍候。"))
    if (connectionError) throw new Error(t("请先重新连接本地服务。"))
    writing.current = true
    generation.current++
    setBusy(true)
    try {
      if (command.action === 'navigationSave') await client.navigationSave(command)
      else await client.command(command)
      const synced = await refresh(true)
      notify(success)
      if (command.action === 'prepareNutstore' || command.action === 'configureDefault' ||
        (command.action === 'configure' && command.kind === 'inherit')) {
        window.clearTimeout(pollTimer.current)
        pollTimer.current = window.setTimeout(() => refresh(), command.action === 'prepareNutstore' ? 5000 : 3500)
      }
      return synced
    } finally {
      writing.current = false
      loading.current = false
      setBusy(false)
    }
  }

  async function run(command: Mutation, success: string) {
    try {
      await submit(command, success)
    } catch (error) {
      notify(messageOf(error))
      if (!writing.current) await refresh(true)
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      notify(t("已复制"))
    } catch {
      notify(t("无法访问剪贴板，请手动复制。"))
    }
  }

  return { data, connectionError, toast, busy, notify, submit, run, copy, refresh,
    preview: client.preview, checkLinks: client.checkLinks }
}
