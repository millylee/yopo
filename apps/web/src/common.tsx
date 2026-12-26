import { t } from './i18n.ts'
import { Button, Icon, type IconName } from '@yopo/ui'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEventHandler, type ReactNode } from 'react'
import type { WebCommand } from '@yopo/protocol'
import { messageOf } from './useLibrary'
import { useWorkspace } from './workspace'

interface ToolProps {
  action: string
  label: string
  icon: IconName
  target?: string
  className?: string
  onClick: MouseEventHandler<HTMLButtonElement>
}

export function Tool({ action, label, icon, target, onClick, className = '' }: ToolProps) {
  return <Button className={('icon ' + className).trim()} title={label} aria-label={label}
    data-act={action} data-id={target} onClick={onClick}><Icon name={icon} /></Button>
}

export function Heading({ title, count, children }: { title: string; count?: string; children?: ReactNode }) {
  useEffect(() => { document.title = title + ' · Yopo' }, [title])
  return (
    <div className="heading row">
      <div className="inline"><h1>{title}</h1>{count && <span className="count">{count}</span>}</div>
      <div className="inline">{children}</div>
    </div>
  )
}

export function Empty({ title, hint, children }: { title: string; hint: string; children?: ReactNode }) {
  return (
    <section className="empty">
      <div className="empty-art" aria-hidden="true">
        <span className="tile"><Icon name="bookmark" /></span>
        <span className="tile"><Icon name="folder" /></span>
        <img src="/brand/yopo-pip.svg" alt="" />
      </div>
      <h2>{title}</h2><p className="hint">{hint}</p>
      {children && <div className="inline">{children}</div>}
    </section>
  )
}

export function More({ total }: { total: number }) {
  const { limit, more } = useWorkspace()
  if (total <= limit) return null
  return <div className="actions"><Button data-act="more" onClick={more}>
    <Icon name="down" />{t("显示更多 · 剩余")} {total - limit} {t("项")}
  </Button></div>
}

export function field(data: FormData, key: string) {
  return String(data.get(key) ?? '').trim()
}

type Submission = { command: WebCommand; success: string; after?: () => void }
interface DialogProps {
  title: string
  save: string
  destructive?: boolean
  disabled?: boolean
  children: ReactNode
  prepare(fields: FormData): Submission
}

export function Dialog({ title, save, destructive = false, disabled = false, prepare, children }: DialogProps) {
  const { busy, closeEditor, submit } = useWorkspace()
  const ref = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const modal = ref.current
    if (!modal) return
    modal.showModal()
    modal.querySelector<HTMLElement>('#fields input, #fields select')?.focus()
    return () => modal.close()
  }, [])

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || disabled) return
    setError('')
    try {
      const { command, success, after } = prepare(new FormData(e.currentTarget))
      const refreshed = await submit(command, success)
      closeEditor()
      if (refreshed) after?.()
    } catch (err) {
      setError(messageOf(err))
    }
  }

  function cancel() {
    if (!busy) closeEditor()
  }

  return (
    <dialog ref={ref} id="modal" aria-labelledby="dialog-title"
      onCancel={e => { e.preventDefault(); cancel() }}>
      <form id="editor" autoComplete="off" onSubmit={handleSubmit}>
        <div className="row">
          <h2 id="dialog-title">{title}</h2>
          <Tool action="cancel" label={t("关闭")} icon="close" onClick={cancel} />
        </div>
        <div id="fields" inert={busy}>{children}</div>
        <div id="error" role="alert" hidden={!error}>{error}</div>
        <div className="actions">
          <Button data-act="cancel" disabled={busy} onClick={cancel}>{t("取消")}</Button>
          <Button type="submit" id="save" disabled={busy || disabled}
            className={destructive ? 'primary destructive' : 'primary'}>{busy ? t("处理中…") : save}</Button>
        </div>
      </form>
    </dialog>
  )
}
