//! One shared library or an independent per-space file. Local transactions never span a network await.
use crate::{App, model::*, remote, store::*};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

#[cfg(windows)]
fn protect(
    _db: &rusqlite::Connection,
    _target: Option<&str>,
    cfg: &remote::RemoteConfig,
    encrypted: Option<&[u8]>,
) -> Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
    let encrypt = encrypted.is_none();
    let bytes = encrypted.unwrap_or(cfg.password.as_bytes());
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // DPAPI reads the input slice and allocates a LocalFree-owned output for this OS user.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        ensure!(
            ok != 0 && !output.pbData.is_null(),
            "系统凭据保护不可用，请检查 Windows 用户"
        );
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod secrets;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use secrets::protect;

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn protect(
    _db: &rusqlite::Connection,
    _target: Option<&str>,
    _cfg: &remote::RemoteConfig,
    _encrypted: Option<&[u8]>,
) -> Result<Vec<u8>> {
    bail!("当前系统不支持凭据保护，无法使用远端配置")
}

pub(crate) mod audit;
mod review;
mod settings;
pub(crate) use settings::load as load_config;
mod transfers;

/// Inspect the configured collection and Yopo file without listing user files.
pub async fn check_directory(dir: &std::path::Path, probe: bool) -> Result<()> {
    let db = rusqlite::Connection::open_with_flags(
        dir.join("yopo.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let (cfg, _) = settings::load(&db, None)?;
    remote::check_directory(&cfg).await?;
    if probe {
        remote::probe(&cfg, settings::LIBRARY_KEY).await?;
        println!("WebDAV 条件创建、条件更新及清理验证通过");
    } else if let Some((_, body)) = remote::get(&cfg, settings::LIBRARY_KEY).await? {
        let bundle = Bundle::read(&body, None)?;
        let mut stmt = db.prepare("SELECT space_id,base FROM sync WHERE kind='inherit'")?;
        let mut rows = stmt.query([])?;
        let mut matches = 0;
        let mut total = 0;
        while let Some(row) = rows.next()? {
            total += 1;
            let id: String = row.get(0)?;
            let base: Option<String> = row.get(1)?;
            if let Some(raw) = base
                && bundle.spaces.get(&id) == Some(&serde_json::from_str::<Snapshot>(&raw)?)
            {
                matches += 1;
            }
        }
        println!("已读回远端书签库，与上次成功同步基准一致的空间：{matches}/{total}");
    } else {
        println!("未找到远端书签库（HTTP 404）");
    }
    Ok(())
}
use serde::{Deserialize, Serialize};
pub use settings::due;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize, PartialEq, Clone)]
struct Bundle {
    schema: u32,
    spaces: BTreeMap<String, Snapshot>,
}

impl Bundle {
    fn read(bytes: &[u8], target: Option<&str>) -> Result<Self> {
        let file: Self = if let Some(id) = target {
            let snapshot: Snapshot = serde_json::from_slice(bytes)?;
            Self {
                schema: 1,
                spaces: BTreeMap::from([(id.to_owned(), snapshot)]),
            }
        } else {
            serde_json::from_slice(bytes)?
        };
        ensure!(
            (file.schema == 1 || (file.schema == 2 && file.spaces.contains_key(PUBLIC)))
                && file.spaces.len() <= 256,
            "远端书签库版本或大小不受支持"
        );
        for (id, snap) in &file.spaces {
            snap.check(id)?;
        }
        file.owners()?;
        Ok(file)
    }
    fn owners(&self) -> Result<BTreeMap<String, String>> {
        let mut ids = BTreeMap::new();
        for (space, snapshot) in &self.spaces {
            for id in snapshot.nodes.keys() {
                ensure!(
                    ids.insert(id.clone(), space.clone()).is_none(),
                    "书签 ID 在多个空间中重复，已暂停同步"
                );
            }
        }
        Ok(ids)
    }
    fn bytes(&self, target: Option<&str>) -> Result<Vec<u8>> {
        Ok(if let Some(id) = target {
            serde_json::to_vec(&self.spaces[id])?
        } else {
            serde_json::to_vec(self)?
        })
    }
}

pub async fn handle(app: &App, req: &Value) -> Result<Value> {
    let requested = match req["action"].as_str() {
        Some("configureDefault" | "syncDefault" | "prepareNutstore") => None,
        _ => {
            let id = req["spaceId"].as_str().context("请选择空间")?;
            check_id(id)?;
            Some(id)
        }
    };
    let _guard = app.sync_lock.lock().await;
    ensure!(
        matches!(
            req["action"].as_str(),
            Some("configure" | "configureDefault")
        ) || !app.cloud_paused()?,
        "云端同步已暂停，请先继续同步"
    );
    if matches!(
        req["action"].as_str(),
        Some("previewRemoteCopy" | "removeRemoteCopy")
    ) {
        return review::detached(app, req, requested.context("请选择空间")?).await;
    }
    if req["action"] == "prepareNutstore" {
        let (cfg, last) = settings::load(&*app.db()?, None)?;
        ensure!(last.is_none(), "已有同步记录，请手动核对后更改路径");
        let endpoint = remote::prepare_nutstore(&cfg).await?;
        settings::configure(
            &mut *app.db()?,
            None,
            &json!({
                "kind":"webdav","endpoint":endpoint,"username":cfg.username,"password":cfg.password
            }),
        )?;
        return Ok(json!({"ok":true}));
    }
    if req["action"] == "configure" || req["action"] == "configureDefault" {
        settings::configure(&mut *app.db()?, requested, req)?;
        return Ok(json!({"ok":true}));
    }
    let target = match requested {
        Some(id)
            if app
                .db()?
                .prepare("SELECT 1 FROM sync WHERE space_id=? AND kind='inherit'")?
                .exists([id])? =>
        {
            None
        }
        custom => custom,
    };
    if req["action"] == "previewConflict" {
        return review::preview_conflict(app, target, requested.context("请选择空间")?).await;
    }
    let result = exchange(app, target, req).await;
    if let Err(e) = &result {
        if let Some(id) = target {
            app.db()?.execute(
                "UPDATE sync SET error=? WHERE space_id=?",
                params![e.to_string(), id],
            )?;
        } else {
            app.db()?
                .execute("UPDATE default_sync SET error=?", [e.to_string()])?;
        }
    }
    let conflicts = result?;
    if let Some(id) = requested
        && let Some(err) = conflicts.get(id)
    {
        bail!("{err}")
    }
    Ok(json!({"ok":true,"conflicts":conflicts.len()}))
}

type Conflicts = BTreeMap<String, String>;

// A conflict belongs to one space. Changes to other spaces in the same object
// must not invalidate a user's resolution, so key it by that space's payload.
fn fingerprint(remote: &Snapshot) -> Result<String> {
    Ok(hex::encode(Sha256::digest(serde_json::to_vec(remote)?)))
}

fn choose(winner: &Snapshot, loser: &Snapshot) -> Snapshot {
    let mut result = winner.clone();
    let at = now();
    for (id, n) in &loser.nodes {
        result.nodes.entry(id.clone()).or_insert_with(|| Node {
            deleted_at: Some(n.deleted_at.unwrap_or(at)),
            ..n.clone()
        });
    }
    result
}

struct Plan {
    revision: i64,
    downloaded: bool,
    next: Library,
    upload: Bundle,
    accepted: BTreeSet<String>,
    conflicts: Conflicts,
}

fn prepare(app: &App, target: Option<&str>, req: &Value, remote: &Bundle) -> Result<Plan> {
    let mut conn = app.db()?;
    let tx = conn.transaction()?;
    let revision = revision(&tx)?;
    let lib = Library::load(&tx)?;
    if public_conflict(&tx)? {
        let shared = tx
            .prepare("SELECT 1 FROM sync WHERE space_id='public' AND kind='inherit'")?
            .exists([])?;
        ensure!(
            target != Some(PUBLIC) && !(target.is_none() && shared),
            "公共空间 ID 已被旧版自建空间占用，已暂停同步，请先核对数据"
        );
    }
    let mut next = lib.clone();
    // Start from the remote bundle so opting out never erases an older cloud copy.
    let mut upload = remote.clone();
    let mut moves = transfers::Moves::default();
    if target.is_none() {
        moves = transfers::align(&tx, &mut next, &mut upload)?;
    }
    let mut conflicts = Conflicts::new();
    let mut accepted = BTreeSet::new();
    let resolve = req["resolve"].as_str();
    let resolving = req["spaceId"].as_str();
    if resolve.is_some() {
        ensure!(
            resolving.is_some() && req["revision"].as_i64() == Some(revision),
            "本地数据已变化，请重新同步后再确认"
        );
    }
    let mut resolved = false;
    for space in &lib.spaces {
        let id = &space.id;
        if target.is_some_and(|t| t != id) {
            continue;
        }
        let (kind, raw, conflict) = tx.query_row(
            "SELECT kind,base,conflict_tag FROM sync WHERE space_id=?",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )?;
        if target.is_none() && kind != "inherit" {
            continue;
        }
        let local = next.snapshot(id)?;
        let mut base: Option<Snapshot> = raw.as_deref().map(serde_json::from_str).transpose()?;
        if let Some(base) = &mut base {
            base.nodes.retain(|k, _| !moves.nodes.contains(k));
        }
        let merged = match upload.spaces.get(id) {
            None => {
                ensure!(
                    base.is_none() && conflict.is_none(),
                    "远端空间「{}」意外消失，已暂停写入",
                    space.name
                );
                local.clone()
            }
            Some(other) if resolve.is_some() && resolving == Some(id) => {
                ensure!(
                    !moves.spaces.contains(id),
                    "存在跨空间转移，请先核对两端数据"
                );
                ensure!(
                    conflict == Some(fingerprint(other)?),
                    "远端空间已变化，请重新同步后再确认"
                );
                lib.backup(&tx, "解决冲突前 · 本机")?;
                let from_remote = choose(other, &local);
                let mut alternative = lib.clone();
                alternative.overlay(&from_remote)?;
                alternative.backup(&tx, "解决冲突前 · 远端")?;
                resolved = true;
                match resolve {
                    Some("local") => choose(&local, other),
                    Some("remote") => from_remote,
                    Some("items") => review::choose_items(&local, other, req)?,
                    _ => bail!("无效的冲突选项"),
                }
            }
            Some(other) => match local.reconcile(base.as_ref(), other) {
                Ok(merged) => merged,
                Err(err) => {
                    ensure!(
                        !moves.spaces.contains(id),
                        "跨空间转移冲突，已停止整批写入：{err}"
                    );
                    conflicts.insert(id.clone(), err.to_string());
                    continue;
                }
            },
        };
        if merged != local {
            next.stage(&merged)?
        }
        accepted.insert(id.clone());
        upload.spaces.insert(id.clone(), merged);
    }
    ensure!(
        resolve.is_none() || resolved,
        "目标空间不再可用，请重新同步"
    );
    if target.is_none() {
        // Only new IDs are discovered. Local-only and custom IDs were skipped above.
        let known: BTreeSet<_> = lib.spaces.iter().map(|s| &s.id).collect();
        for (id, snapshot) in &upload.spaces {
            if known.contains(id) {
                continue;
            }
            next.spaces.push(snapshot.space.clone());
            next.stage(snapshot)?;
            accepted.insert(id.clone());
        }
        ensure!(
            next.spaces.len() <= 256 && upload.spaces.len() <= 256,
            "空间总数超过 256"
        );
        // Schema 1 writers discard the builtin marker when reserializing JSON.
        // Fence them out only when a shared file actually contains public.
        if upload.spaces.contains_key(PUBLIC) {
            upload.schema = 2;
        }
    }
    // Check the entire proposed local and remote trees before sending any PUT.
    // A missing or excluded half of a move must never be committed on its own.
    ensure!(
        moves.spaces.is_subset(&accepted),
        "转移涉及未加入同一书签库的空间，已暂停同步"
    );
    validate(&next.nodes, &next.spaces)?;
    moves.check_removals(&lib, &next)?;
    upload.owners()?;
    for id in &accepted {
        upload.spaces[id].check(id)?;
    }
    if next != lib {
        lib.backup(&tx, "远端合并前")?;
    }
    tx.commit()?;
    Ok(Plan {
        revision,
        downloaded: next != lib,
        next,
        upload,
        accepted,
        conflicts,
    })
}

// A PUT (or Nutstore MOVE) may commit while its reply is lost. Only an exact
// read-back proves that this older local state became a common ancestor.
// Keep every local edit and dirty flag that arrived after sending the bytes.
fn confirm_upload(app: &App, remote: &Bundle, body: &[u8]) -> Result<()> {
    let mut conn = app.db()?;
    let Some(expected) = conn
        .query_row(
            "SELECT digest FROM pending_default_upload WHERE id=1",
            [],
            |r| r.get::<_, Vec<u8>>(0),
        )
        .optional()?
    else {
        return Ok(());
    };
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM pending_default_upload", [])?;
    if expected == Sha256::digest(body).as_slice() {
        let at = now();
        for (id, snapshot) in &remote.spaces {
            tx.execute(
                "UPDATE sync SET base=?,last_sync=? WHERE space_id=? AND kind='inherit'",
                params![serde_json::to_string(snapshot)?, at, id],
            )?;
        }
        tx.execute("UPDATE default_sync SET last_sync=?", [at])?;
    }
    tx.commit()?;
    Ok(())
}

async fn exchange(app: &App, target: Option<&str>, req: &Value) -> Result<Conflicts> {
    let (cfg, last) = settings::load(&*app.db()?, target)?;
    let key = target.unwrap_or(settings::LIBRARY_KEY);
    if last.is_none() {
        remote::probe(&cfg, key).await?
    }
    let (etag, remote) = match remote::get(&cfg, key).await? {
        Some((tag, bytes)) => {
            let bundle = Bundle::read(&bytes, target).context("远端格式或空间校验失败，未覆盖")?;
            if target.is_none() {
                confirm_upload(app, &bundle, &bytes)?;
            }
            (Some(tag), bundle)
        }
        None => {
            ensure!(
                last.is_none() && req["resolve"].is_null(),
                "远端文件意外消失，已暂停同步，请检查地址或恢复备份"
            );
            (
                None,
                Bundle {
                    schema: 1,
                    spaces: BTreeMap::new(),
                },
            )
        }
    };
    let plan = prepare(app, target, req, &remote)?;
    if plan.upload != remote || etag.is_none() {
        let bytes = plan.upload.bytes(target)?;
        // Never acknowledge a merge whose remote edits were not yet written
        // to this device. Those require the normal reconciliation path.
        if target.is_none()
            && !plan.downloaded
            && plan.conflicts.is_empty()
            && req["resolve"].is_null()
        {
            app.db()?.execute(
                "INSERT OR REPLACE INTO pending_default_upload(id,digest) VALUES(1,?)",
                [Sha256::digest(&bytes).to_vec()],
            )?;
        }
        remote::put(&cfg, key, etag.as_deref(), bytes).await?;
    }
    // No SQLite transactions span a network await. Never overwrite a newer local edit.
    let mut conn = app.db()?;
    let tx = conn.transaction()?;
    let edited = revision(&tx)? != plan.revision;
    // A newly created space may be edited while its first PUT is in flight.
    // Keep the published version as ancestor and re-queue any newer local edits.
    ensure!(
        !(edited && plan.downloaded),
        "同步期间发生本地编辑，已保留，请重新同步"
    );
    let current = Library::load(&tx)?;
    let changed = plan.downloaded;
    if changed {
        plan.next.write(&tx, &current)?;
        log(
            &tx,
            &uuid(),
            "sync",
            &json!({"action":"merge","spaceId":target}),
        )?;
    }
    let at = now();
    for id in &plan.accepted {
        let dirty = edited && current.snapshot(id)? != plan.upload.spaces[id];
        tx.execute("UPDATE sync SET base=?,last_sync=?,dirty=?,error=NULL,conflict_tag=NULL WHERE space_id=?",
            params![serde_json::to_string(&plan.upload.spaces[id])?,at,dirty,id])?;
    }
    for (id, err) in &plan.conflicts {
        tx.execute(
            "UPDATE sync SET error=?,conflict_tag=? WHERE space_id=?",
            params![err, fingerprint(&remote.spaces[id])?, id],
        )?;
    }
    if target.is_none() {
        tx.execute("DELETE FROM pending_default_upload", [])?;
        tx.execute("UPDATE default_sync SET last_sync=?,error=NULL", [at])?;
    }
    tx.commit()?;
    if changed {
        app.changed.notify_waiters();
    }
    Ok(plan.conflicts)
}
