//! Read-only previews and explicit decisions on previously observed data.
//! Caller holds App::sync_lock across the whole exchange, not the SQLite lock.
use super::{Bundle, choose, fingerprint, settings};
use crate::{
    App,
    model::*,
    remote::{self, RemoteConfig},
    store::{Library, now, revision},
};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

fn differences<'a>(local: &'a Snapshot, remote: &'a Snapshot) -> BTreeSet<&'a String> {
    local
        .nodes
        .keys()
        .chain(remote.nodes.keys())
        .filter(|&id| local.nodes.get(id) != remote.nodes.get(id))
        .collect()
}

pub(super) async fn preview_conflict(app: &App, target: Option<&str>, id: &str) -> Result<Value> {
    let (cfg, _) = settings::load(&*app.db()?, target)?;
    let (_, raw) = remote::get(&cfg, target.unwrap_or(settings::LIBRARY_KEY))
        .await?
        .context("远端副本已不存在")?;
    let bundle = Bundle::read(&raw, target)?;
    let other = bundle.spaces.get(id).context("找不到远端空间")?;
    let tag = fingerprint(other)?;
    let conn = app.db()?;
    ensure!(
        conn.prepare("SELECT 1 FROM sync WHERE space_id=? AND conflict_tag=?")?
            .exists(params![id, tag])?,
        "冲突已变化，请重新同步并核对"
    );
    let local = Library::load(&conn)?.snapshot(id)?;
    let items = differences(&local, other)
        .into_iter()
        .map(|k| {
            json!({
                "id":k,"local":local.nodes.get(k),"remote":other.nodes.get(k)
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({"ok":true,"revision":revision(&conn)?,"tag":tag,
        "localName":local.space.name,"remoteName":other.space.name,"items":items}))
}

pub(super) fn choose_items(local: &Snapshot, other: &Snapshot, req: &Value) -> Result<Snapshot> {
    ensure!(
        req["tag"] == fingerprint(other)?,
        "远端冲突版本已改变，请重新预览"
    );
    let choices = req["choices"]
        .as_object()
        .context("请逐项选择要保留的版本")?;
    let ids = differences(local, other);
    ensure!(choices.len() == ids.len(), "差异数量已变化，请重新核对");
    let mut result = local.clone();
    result.space.name = match req["nameChoice"].as_str() {
        Some("local") => local.space.name.clone(),
        Some("remote") => other.space.name.clone(),
        _ => bail!("请选择空间名称版本"),
    };
    let time = now();
    for id in ids {
        let left = local.nodes.get(id);
        let right = other.nodes.get(id);
        if let (Some(l), Some(r)) = (left, right) {
            ensure!(l.kind == r.kind, "冲突节点类型不一致，无法逐项合并");
        }
        let selected = match choices.get(id).and_then(Value::as_str) {
            Some("local") => left,
            Some("remote") => right,
            _ => bail!("请为每项差异选择版本"),
        };
        // Selecting the absent side never erases the other payload.
        let mut node = selected.or(left).or(right).context("原节点已变化")?.clone();
        if selected.is_none() {
            node.deleted_at.get_or_insert(time);
        }
        result.nodes.insert(id.clone(), node);
    }
    result
        .check(&local.space.id)
        .context("所选结果不能组成完整书签树，请同时核对父目录及子项")?;
    Ok(result)
}

fn origin(cfg: &RemoteConfig) -> Result<String> {
    let raw = serde_json::to_vec(&(
        &cfg.kind,
        &cfg.endpoint,
        &cfg.bucket,
        &cfg.region,
        &cfg.username,
    ))?;
    Ok(hex::encode(Sha256::digest(raw)))
}

// Record only the destination and snapshot fingerprints. No additional
// credentials, remote URLs, or plaintext copies of the bookmarks are kept.
pub(super) fn track_detach(db: &Connection, id: &str, next: &str) -> Result<()> {
    let kind: Option<String> = db
        .query_row("SELECT kind FROM sync WHERE space_id=?", [id], |r| r.get(0))
        .optional()?;
    if kind.as_deref() == Some(next) {
        return Ok(());
    }
    db.execute("DELETE FROM detached_copies WHERE space_id=?", [id])?;
    if next != "local" || id == PUBLIC || kind.as_deref() != Some("inherit") {
        return Ok(());
    }
    let base: Option<(String, i64)> = db
        .query_row(
            "SELECT base,last_sync FROM sync WHERE space_id=? AND conflict_tag IS NULL
         AND base IS NOT NULL AND last_sync IS NOT NULL",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((body, at)) = base {
        // Losing a key must not prevent the user from opting out of sync.
        if let (Ok((cfg, Some(_))), Ok(snapshot)) = (
            settings::load(db, None),
            serde_json::from_str::<Snapshot>(&body),
        ) && snapshot.space.id == id
        {
            db.execute(
                "INSERT INTO detached_copies VALUES(?,?,?,?)",
                params![id, origin(&cfg)?, fingerprint(&snapshot)?, at],
            )?;
        }
    }
    Ok(())
}

pub(super) async fn detached(app: &App, req: &Value, id: &str) -> Result<Value> {
    ensure!(id != PUBLIC, "公共空间不能清理远端副本");
    let (cfg, last) = settings::load(&*app.db()?, None)?;
    let mut location = url::Url::parse(&cfg.endpoint).context("存储地址无效")?;
    location.set_query(None);
    location.set_fragment(None);
    let _ = location.set_username("");
    let _ = location.set_password(None);
    if cfg.kind == "s3" {
        location.set_path(&format!(
            "/{}/yopo/v1/{}.json",
            cfg.bucket,
            settings::LIBRARY_KEY
        ));
    }
    let (at, tag, saved, rev) = {
        let conn = app.db()?;
        let (at, tag, saved) = conn
            .query_row(
                "SELECT d.last_sync,d.origin_tag,d.snapshot_tag FROM sync s
             LEFT JOIN detached_copies d ON d.space_id=s.space_id
             WHERE s.space_id=? AND s.kind='local'",
                [id],
                |r| {
                    Ok((
                        r.get::<_, Option<i64>>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?
            .context("请先将此空间设为仅本地")?;
        (at, tag, saved, revision(&conn)?)
    };
    let key = settings::LIBRARY_KEY;
    let read = remote::get(&cfg, key).await?;
    let remote = read
        .as_ref()
        .map(|(_, raw)| Bundle::read(raw, None))
        .transpose()?;
    let snapshot = remote.as_ref().and_then(|v| v.spaces.get(id));
    let expected = origin(&cfg)?;
    let reason = match snapshot {
        None => "默认书签库中没有这个空间的副本。",
        Some(_) if last.is_none() || tag.as_ref() != Some(&expected) => {
            "缺少同一默认存储的可靠同步记录，已保留远端副本。"
        }
        Some(s) if saved.as_ref() != Some(&fingerprint(s)?) => {
            "远端内容与停用同步前不同，请先在其他设备核对。"
        }
        _ => "",
    };
    let can_remove = reason.is_empty();
    let token = if let Some((etag, body)) = read.as_ref() {
        hex::encode(Sha256::digest(serde_json::to_vec(&(
            id,
            rev,
            expected,
            etag,
            hex::encode(Sha256::digest(body)),
        ))?))
    } else {
        String::new()
    };
    if req["action"] == "previewRemoteCopy" {
        let nodes = snapshot
            .into_iter()
            .flat_map(|s| s.nodes.values())
            .collect::<Vec<_>>();
        let trashed = nodes.iter().filter(|n| n.deleted_at.is_some()).count();
        let folders = nodes
            .iter()
            .filter(|n| n.deleted_at.is_none() && n.kind == "folder")
            .count();
        return Ok(
            json!({"ok":true,"revision":rev,"location":location.as_str(),"lastSync":at,
            "name":snapshot.map(|s|s.space.name.as_str()).unwrap_or(""),"exists":snapshot.is_some(),
            "canRemove":can_remove,"reason":reason,"token":token,
            "trashed":trashed,"bookmarks":nodes.len()-folders-trashed,"folders":folders,"nodes":nodes}),
        );
    }
    ensure!(can_remove, "{reason}");
    ensure!(
        req["confirmed"] == true && req["revision"] == rev && req["token"] == token,
        "预览已过期，重新核对远端副本再确认"
    );
    let (etag, body) = read.context("远端文件不存在")?;
    // Keep all other snapshots and unknown envelope metadata intact. Only
    // update the shared object under the original strong ETag. Never DELETE.
    let mut output: Value = serde_json::from_slice(&body)?;
    output["spaces"]
        .as_object_mut()
        .context("远端格式错误")?
        .remove(id)
        .context("远端空间已不存在")?;
    let bytes = serde_json::to_vec(&output)?;
    Bundle::read(&bytes, None)?;
    {
        let mut db = app.db()?;
        let tx = db.transaction()?;
        ensure!(revision(&tx)? == rev, "预览后本地已发生变化");
        let mut backup = Library::load(&tx)?;
        let local = backup.snapshot(id)?;
        backup.overlay(&choose(snapshot.context("缺少远端副本")?, &local))?;
        backup.backup(&tx, "清理远端副本前")?;
        tx.commit()?;
    }
    remote::put(&cfg, key, Some(&etag), bytes.clone()).await?;
    let (_, actual) = remote::get(&cfg, key)
        .await?
        .context("清理后无法读取远端库，请先核对")?;
    ensure!(actual == bytes, "清理后远端副本已变化，请重新查看");
    app.db()?
        .execute("DELETE FROM detached_copies WHERE space_id=?", [id])?;
    Ok(json!({"ok":true}))
}
