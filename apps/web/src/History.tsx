import { t, systemMessage } from './i18n.ts'
import { Button, Icon } from '@yopo/ui'
import type { SnapshotInfo } from '@yopo/protocol'
import { Empty, Heading, More } from './common'
import { formatTime } from './library'
import { useWorkspace } from './workspace'

export function History() {
  const { data, edit, run, limit } = useWorkspace()
  const { snapshots } = data
  function restore(snapshot: SnapshotInfo) {
    if (data.retention) return edit({kind:'restore',snapshot})
    edit({
      kind: 'confirm', title: t("恢复整个书签库？"), submit: t("恢复快照"),
      message: t("所有空间的书签将恢复到 ") + formatTime(snapshot.createdAt) +
        t(" 的版本。之后添加的书签会移入回收站，当前状态会先保存为快照。"),
      command: { action: 'restore', snapshotId: snapshot.id, revision: data.revision },
      success: t("已恢复快照"),
    })
  }
  return (
    <>
      <Heading title={t("历史快照")}>
        {data.retention && <Button data-act="retention" onClick={() => edit({ kind: 'cleanup', days: data.retention!.days })}>
          {t("备份与清理")}
        </Button>}
        <Button data-act="snapshot" onClick={() => run({ action: 'snapshot' }, t("已创建本地快照"))}>
          <Icon name="plus" />{t("创建快照")}
        </Button>
      </Heading>
      <p className="hint">{t("快照保存在本机，包含所有空间里的书签和文件夹。系统会在移入回收站和恢复前自动备份。")}</p>
      {snapshots.length === 0 && <Empty title={t("还没有快照")} hint={t("整理书签前，先保存一份当前状态。")} />}
      {snapshots.slice(0, limit).map(snapshot => (
        <article key={snapshot.id} className="panel">
          <div className="row">
            <div><h3>{systemMessage(snapshot.reason)}</h3><small>{formatTime(snapshot.createdAt)}</small></div>
            <Button data-act="restore-snapshot" data-id={snapshot.id} onClick={() => restore(snapshot)}>
              <Icon name="history" />{t("恢复快照")}
            </Button>
          </div>
        </article>
      ))}
      <More total={snapshots.length} />
    </>
  )
}
