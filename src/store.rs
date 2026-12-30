use crate::model::*;
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, path::Path};
use uuid::Uuid;
mod retention;
mod space_prefs;
mod sync_health;
pub use retention::{maintenance, prune_due};
pub(crate) use sync_health::compare_remote;
pub use sync_health::{sync_audit, sync_health};

pub fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
pub fn uuid() -> String {
    Uuid::new_v4().to_string()
}
pub fn open(dir: &Path) -> Result<Connection> {
    let db = Connection::open(dir.join("yopo.db"))?;
    db.execute_batch(include_str!("schema.sql"))?;
    Ok(db)
}
pub fn revision(db: &Connection) -> Result<i64> {
    Ok(db.query_row(
        "SELECT coalesce(max(revision),0) FROM operations",
        [],
        |r| r.get(0),
    )?)
}
pub fn public_conflict(db: &Connection) -> Result<bool> {
    Ok(!db
        .prepare("SELECT 1 FROM builtin_spaces WHERE id='public'")?
        .exists([])?)
}
pub fn log(db: &Connection, id: &str, client: &str, body: &Value) -> Result<()> {
    db.execute(
        "INSERT INTO operations(id,client,created_at,body) VALUES(?,?,?,?)",
        params![id, client, now(), body.to_string()],
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Library {
    pub spaces: Vec<Space>,
    pub nodes: Tree,
}

impl Library {
    pub fn load(db: &Connection) -> Result<Self> {
        let spaces = db
            .prepare("SELECT id,name FROM spaces ORDER BY rowid")?
            .query_map([], |r| {
                Ok(Space {
                    id: r.get(0)?,
                    name: r.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let nodes = db
            .prepare("SELECT id,space_id,parent_id,kind,title,url,sort,deleted_at FROM nodes")?
            .query_map([], |r| {
                let n = Node {
                    id: r.get(0)?,
                    space_id: r.get(1)?,
                    parent_id: r.get(2)?,
                    kind: r.get(3)?,
                    title: r.get(4)?,
                    url: r.get(5)?,
                    sort: r.get(6)?,
                    deleted_at: r.get(7)?,
                };
                Ok((n.id.clone(), n))
            })?
            .collect::<rusqlite::Result<Tree>>()?;
        Ok(Self { spaces, nodes })
    }
    pub fn snapshot(&self, id: &str) -> Result<Snapshot> {
        let space = self
            .spaces
            .iter()
            .find(|s| s.id == id)
            .context("找不到空间")?
            .clone();
        let nodes = self
            .nodes
            .iter()
            .filter(|(_, n)| n.space_id == id)
            .map(|(k, n)| (k.clone(), n.clone()))
            .collect();
        Ok(Snapshot {
            space,
            nodes,
            schema: 1,
            builtin: id == PUBLIC,
        })
    }
    pub fn backup(&self, db: &Connection, reason: &str) -> Result<String> {
        let id = uuid();
        db.execute(
            "INSERT INTO snapshots VALUES(?,?,?,?)",
            params![id, now(), reason, serde_json::to_string(self)?],
        )?;
        db.execute(
            "DELETE FROM snapshots WHERE (SELECT days FROM retention WHERE id=1)=0 AND reason!='手动备份' AND rowid NOT IN
             (SELECT rowid FROM snapshots WHERE reason!='手动备份' ORDER BY rowid DESC LIMIT 30)",
            [],
        )?;
        Ok(id)
    }
    pub fn write(&self, db: &Connection, prev: &Library) -> Result<()> {
        validate(&self.nodes, &self.spaces)?;
        let mut touched = HashSet::new();
        for space in &self.spaces {
            if !prev.spaces.contains(space) {
                db.execute(
                    "INSERT INTO spaces VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET name=excluded.name",
                    params![space.id, space.name],
                )?;
                touched.insert(&space.id);
            }
        }
        let mut checked = HashSet::new();
        let mut st = db.prepare(
            "INSERT INTO nodes VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
             space_id=excluded.space_id, parent_id=excluded.parent_id, title=excluded.title, url=excluded.url,
             sort=excluded.sort, deleted_at=excluded.deleted_at",
        )?;
        for n in self.nodes.values() {
            let old = prev.nodes.get(&n.id);
            if old == Some(n) {
                continue;
            }
            if let Some(o) = old {
                ensure!(o.kind == n.kind, "节点身份冲突");
                if o.space_id != n.space_id {
                    if checked.insert((&o.space_id, &n.space_id)) {
                        check_destination(db, &o.space_id, &n.space_id)?;
                    }
                    touched.insert(&o.space_id);
                }
            }
            st.execute(params![
                n.id,
                n.space_id,
                n.parent_id,
                n.kind,
                n.title,
                n.url,
                n.sort,
                n.deleted_at
            ])?;
            touched.insert(&n.space_id);
        }
        for sid in touched {
            db.execute("UPDATE sync SET dirty=1 WHERE space_id=?", [sid])?;
        }
        Ok(())
    }

    // Never infer deletion from absence in a remote snapshot.
    pub fn overlay(&mut self, snap: &Snapshot) -> Result<()> {
        self.stage(snap)?;
        validate(&self.nodes, &self.spaces)
    }
    // An incoming batch may include a new parent in a different workspace.
    // The sync planner validates the final combined tree before writing it.
    pub fn stage(&mut self, snap: &Snapshot) -> Result<()> {
        let space = self
            .spaces
            .iter_mut()
            .find(|s| s.id == snap.space.id)
            .context("缺少本地空间")?;
        space.name.clone_from(&snap.space.name);
        for (id, n) in &snap.nodes {
            if let Some(cur) = self.nodes.get(id) {
                ensure!(
                    cur.space_id == n.space_id && cur.kind == n.kind,
                    "节点 ID 与其他空间冲突"
                );
            }
            self.nodes.insert(id.clone(), n.clone());
        }
        Ok(())
    }
}

pub fn state(db: &Connection, request: &Value, native: bool) -> Result<Value> {
    let rev = revision(db)?;
    let lib = Library::load(db)?;
    let mut result = json!({"ok":true,"revision":rev,"spaces":space_prefs::list(db)?,
        "transferVersion":1,"spacePrefsVersion":1,
        "navigationVersion":1,"navigationRevision":crate::navigation::revision(db)?});
    if public_conflict(db)? {
        result["publicConflict"] = json!(true);
    }
    let offset = if native {
        request["offset"].as_u64().unwrap_or(0) as usize
    } else {
        0
    };
    if offset > 0
        && let Some(v) = request["revision"].as_i64()
    {
        ensure!(v == rev, "读取期间数据已变化，请重试");
    }
    let mut nodes = Vec::new();
    let mut size = serde_json::to_vec(&result)?.len();
    for node in lib.nodes.values().skip(offset) {
        if native {
            size += serde_json::to_vec(node)?.len() + 1;
            if size > 850_000 {
                ensure!(!nodes.is_empty(), "数据超过本机消息限制");
                break;
            }
        }
        nodes.push(node);
    }
    let end = offset + nodes.len();
    result["nodes"] = json!(nodes);
    result["nextOffset"] = json!((end < lib.nodes.len()).then_some(end));
    if !native {
        result["retention"] = json!({"days":retention::days(db)?});
        let snapshots = db
            .prepare("SELECT id,created_at,reason FROM snapshots ORDER BY rowid DESC")?
            .query_map([], |r| {
                Ok(json!({
                    "id":r.get::<_,String>(0)?,
                    "createdAt":r.get::<_,i64>(1)?,
                    "reason":r.get::<_,String>(2)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        result["snapshots"] = json!(snapshots);
        let configs = db
            .prepare(
                "SELECT s.id,c.kind,endpoint,username,bucket,region,last_sync,error,
                 dirty AND c.kind!='local', conflict_tag IS NOT NULL,mode
                 FROM spaces s JOIN effective_sync c ON c.space_id=s.id ORDER BY s.rowid",
            )?
            .query_map([], |r| {
                Ok(json!({
                    "spaceId":r.get::<_,String>(0)?,
                    "kind":r.get::<_,String>(1)?,
                    "endpoint":r.get::<_,String>(2)?,
                    "username":r.get::<_,String>(3)?,
                    "bucket":r.get::<_,String>(4)?,
                    "region":r.get::<_,String>(5)?,
                    "lastSync":r.get::<_,Option<i64>>(6)?,
                    "error":r.get::<_,Option<String>>(7)?,
                    "dirty":r.get::<_,bool>(8)?,
                    "conflict":r.get::<_,bool>(9)?,
                    "mode":r.get::<_,String>(10)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        result["sync"] = json!(configs);
        result["defaultSync"] = db.query_row(
            "SELECT coalesce(kind,'local'),coalesce(endpoint,''),coalesce(username,''),
             coalesce(bucket,''),coalesce(region,''),last_sync,error,
             d.id IS NOT NULL AND (last_sync IS NULL OR EXISTS(
                 SELECT 1 FROM sync WHERE kind='inherit' AND dirty=1))
             FROM (SELECT 1) LEFT JOIN default_sync d ON d.id=1",
            [],
            |r| {
                Ok(json!({
                    "kind":r.get::<_,String>(0)?,
                    "endpoint":r.get::<_,String>(1)?,
                    "username":r.get::<_,String>(2)?,
                    "bucket":r.get::<_,String>(3)?,
                    "region":r.get::<_,String>(4)?,
                    "lastSync":r.get::<_,Option<i64>>(5)?,
                    "error":r.get::<_,Option<String>>(6)?,
                    "dirty":r.get::<_,bool>(7)?
                }))
            },
        )?;
    }
    Ok(result)
}

pub fn command(db: &mut Connection, req: &Value, native: bool) -> Result<Value> {
    let action = req["action"].as_str().context("缺少操作")?;
    if action == "state" {
        return state(db, req, native);
    }
    ensure!(!native || action == "apply", "扩展不允许此操作");
    if action == "previewRestore" {
        let before = Library::load(db)?;
        let restored = restore_plan(db, req, &before)?;
        let changes: Vec<_> = restored
            .nodes
            .values()
            .filter(|node| before.nodes.get(&node.id) != Some(node))
            .map(|node| json!({"id":node.id,"before":before.nodes.get(&node.id),"after":node}))
            .collect();
        let spaces: Vec<_> = restored
            .spaces
            .iter()
            .zip(&before.spaces)
            .filter(|(after, old)| after != old)
            .map(|(after, old)| json!({"id":old.id,"before":old.name,"after":after.name}))
            .collect();
        return Ok(json!({"ok":true,"revision":revision(db)?,"changes":changes,"spaces":spaces}));
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut id = uuid();
    let mut client = "web".to_owned();
    if action == "apply" {
        id = req["id"].as_str().context("缺少操作 ID")?.to_string();
        client = req["clientId"]
            .as_str()
            .context("缺少客户端 ID")?
            .to_string();
        check_id(&id)?;
        check_id(&client)?;
        if let Some((rev, body)) = tx
            .query_row(
                "SELECT revision,body FROM operations WHERE id=?",
                [&id],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
        {
            let matches = if body.is_empty() {
                retention::matches_receipt(&tx, &id, req)?
            } else {
                serde_json::from_str::<Value>(&body)? == *req
            };
            ensure!(matches, "操作 ID 重复且内容不同");
            return Ok(json!({"ok":true,"status":"committed","revision":rev}));
        }
    }
    let old = Library::load(&tx)?;
    let mut lib = old.clone();
    match action {
        "spacePrefs" => space_prefs::edit(&tx, &mut lib, req)?,
        "space" => {
            ensure!(
                req["space"].get("archived").is_none() && req["space"].get("order").is_none(),
                "归档和排序请在空间管理中操作"
            );
            let space: Space = serde_json::from_value(req["space"].clone())?;
            ensure!(
                space.id != PUBLIC,
                "公共空间为保留 ID，不能更改名称或重复创建"
            );
            if let Some(s) = lib.spaces.iter_mut().find(|s| s.id == space.id) {
                *s = space
            } else {
                ensure!(lib.spaces.len() < 256, "空间数已达上限");
                lib.spaces.push(space);
            }
        }
        "apply" if req["transfer"] == true => {
            ensure!(
                req["revision"].as_i64() == Some(revision(&tx)?),
                "书签已改变，请刷新后重新选择转移项"
            );
            transfer(
                &old,
                &mut lib,
                serde_json::from_value(req["changes"].clone())?,
            )?;
            old.backup(&tx, "批量转移前")?;
        }
        "apply" => {
            let changes: Vec<Change> = serde_json::from_value(req["changes"].clone())?;
            ensure!(
                !changes.is_empty() && changes.len() <= 50000,
                "操作数量异常"
            );
            let mut seen = HashSet::new();
            let mut deletions = 0;
            for ch in changes {
                let n = ch.after;
                ensure!(seen.insert(n.id.clone()), "一次操作不能重复修改同一节点");
                let cur = old.nodes.get(&n.id);
                ensure!(
                    ch.before.as_ref().is_none_or(|b| b.space_id == n.space_id),
                    "跨空间移动需要明确的转移请求"
                );
                let merged = merge_node(ch.before.as_ref(), cur, &n)?;
                if merged.deleted_at.is_some() && cur.is_some_and(|v| v.deleted_at.is_none()) {
                    deletions += 1;
                }
                lib.nodes.insert(n.id, merged);
            }
            if deletions > 0 {
                ensure!(
                    !native || deletions <= 50,
                    "检测到批量删除，已暂停，请在导航页核对"
                );
                old.backup(&tx, "移入回收站前")?;
            }
        }
        "snapshot" => {
            old.backup(&tx, "手动备份")?;
        }
        "restore" => {
            ensure!(
                req["revision"].as_i64() == Some(revision(&tx)?),
                "数据已变化，请刷新后重试"
            );
            lib = restore_plan(&tx, req, &old)?;
            old.backup(&tx, "恢复快照前")?;
        }
        _ => bail!("不支持此操作"),
    }
    lib.write(&tx, &old)?;
    if action == "space" {
        let space = &req["space"];
        space_prefs::appearance(&tx, space["id"].as_str().context("空间 ID 无效")?, space)?;
    }
    if action == "space" && req["localOnly"] == true {
        let sid = req["space"]["id"].as_str().context("空间 ID 无效")?;
        ensure!(
            !old.spaces.iter().any(|s| s.id == sid),
            "修改已有空间的同步方式请使用同步设置"
        );
        tx.execute(
            "UPDATE sync SET kind='local', dirty=0 WHERE space_id=?",
            [sid],
        )?;
    }
    log(&tx, &id, &client, req)?;
    let rev = revision(&tx)?;
    tx.commit()?;
    Ok(json!({"ok":true,"status":"committed","revision":rev}))
}

// Preview and apply use exactly the same tree transformation. The preview
// never inserts a backup or increments the revision; apply rechecks both
// the snapshot identity and the caller's revision in the write transaction.
fn restore_plan(db: &Connection, req: &Value, old: &Library) -> Result<Library> {
    let raw: String = db
        .query_row(
            "SELECT body FROM snapshots WHERE id=?",
            [req["snapshotId"].as_str().context("缺少快照 ID")?],
            |r| r.get(0),
        )
        .context("快照不存在")?;
    let saved: Library = serde_json::from_str(&raw)?;
    let mut lib = old.clone();
    for s in saved.spaces {
        if let Some(current) = lib.spaces.iter_mut().find(|x| x.id == s.id) {
            *current = s;
        }
    }
    // Keep newer spaces. Additions made after the snapshot go to trash.
    let at = now();
    for n in lib.nodes.values_mut() {
        if let Some(replacement) = saved.nodes.get(&n.id) {
            ensure!(replacement.kind == n.kind, "快照与当前节点类型冲突");
            if replacement.space_id != n.space_id {
                check_destination(db, &n.space_id, &replacement.space_id)?;
            }
        } else {
            n.deleted_at.get_or_insert(at);
            if n.parent_id
                .as_ref()
                .and_then(|id| saved.nodes.get(id))
                .is_some_and(|p| p.space_id != n.space_id)
            {
                n.parent_id = None;
            }
        }
    }
    lib.nodes.extend(saved.nodes);
    validate(&lib.nodes, &lib.spaces)?;
    Ok(lib)
}

// One library PUT can move objects atomically. Separate providers, and
// transitions from a local-only space to an active provider, cannot.
fn check_destination(db: &Connection, from: &str, to: &str) -> Result<()> {
    ensure!(
        (from != PUBLIC && to != PUBLIC) || !public_conflict(db)?,
        "公共空间 ID 已被旧版空间占用，无法安全转移"
    );
    let permitted = db
        .prepare(
            "SELECT 1 FROM effective_sync a, effective_sync b
         WHERE a.space_id=? AND b.space_id=?
         AND a.conflict_tag IS NULL AND b.conflict_tag IS NULL
         AND ((a.mode='inherit' AND b.mode='inherit') OR (a.kind='local' AND b.kind='local'))",
        )?
        .exists([from, to])?;
    ensure!(
        permitted,
        "请先处理同步冲突。仅支持在同一默认书签库或两个仅本地空间之间转移"
    );
    Ok(())
}

// Apply the complete batch in memory before saving any node. An explicit
// move may change location only: an edit/delete needs its own normal command.
fn transfer(old: &Library, next: &mut Library, changes: Vec<Change>) -> Result<()> {
    ensure!((1..=50_000).contains(&changes.len()), "转移数量异常");
    let mut seen = HashSet::new();
    for Change { before, after } in changes {
        ensure!(seen.insert(after.id.clone()), "重复的转移节点");
        ensure!(after.deleted_at.is_none(), "不能转移回收站中的节点");
        ensure!(
            old.nodes.get(&after.id) == before.as_ref(),
            "转移前节点内容已改变或 ID 重复"
        );
        if let Some(b) = before {
            ensure!(
                b.deleted_at.is_none()
                    && b.kind == after.kind
                    && b.title == after.title
                    && b.url == after.url,
                "转移时不能更改节点内容、类型或删除状态"
            );
        }
        next.nodes.insert(after.id.clone(), after);
    }
    for item in old.nodes.values() {
        let Some(parent) = &item.parent_id else {
            continue;
        };
        let destination = next
            .nodes
            .get(parent)
            .context("缺少父目录")?
            .space_id
            .clone();
        if destination == item.space_id {
            continue;
        }
        let moved = next.nodes.get_mut(&item.id).context("转移节点不存在")?;
        if item.deleted_at.is_some() {
            // Keep a separately retired subtree in its original trash.
            moved.parent_id = None;
        } else {
            ensure!(
                moved.space_id == destination && moved.parent_id == item.parent_id,
                "转移文件夹必须完整保留所有子项及层级"
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_public_id_is_not_reclassified_even_when_its_name_matches() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let legacy = Connection::open(dir.path().join("yopo.db"))?;
        legacy.execute_batch(
            "CREATE TABLE spaces(id TEXT PRIMARY KEY,name TEXT NOT NULL);
             INSERT INTO spaces VALUES ('public','公共空间');",
        )?;
        drop(legacy);
        for _ in 0..2 {
            let db = open(dir.path())?;
            for native in [false, true] {
                let view = state(&db, &json!({}), native)?;
                assert_eq!(view["publicConflict"], true);
                assert_eq!(view["spaces"][0], json!({"id":"public","name":"公共空间"}));
            }
            assert!(check_destination(&db, "work", "public").is_err());
        }
        Ok(())
    }
}
