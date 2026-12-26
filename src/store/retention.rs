//! Cleaning is opt-in. Retain manual snapshots, the newest automatic
//! snapshot, every enrolment backup and the newest switch for each profile.
use super::{now, revision};
use crate::App;
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path};

const DAY: i64 = 86_400_000;
const HOUR: i64 = 3_600_000;

pub(super) fn days(db: &Connection) -> Result<i64> {
    Ok(db.query_row("SELECT days FROM retention WHERE id=1", [], |r| r.get(0))?)
}

pub(super) fn matches_receipt(db: &Connection, id: &str, request: &Value) -> Result<bool> {
    let digest: Vec<u8> = db.query_row(
        "SELECT digest FROM operation_receipts WHERE id=?",
        [id],
        |r| r.get(0),
    )?;
    Ok(digest == Sha256::digest(serde_json::to_vec(request)?).as_slice())
}

fn ordinary(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !meta.is_symlink()
}

fn backup_info(dir: &Path, name: &str) -> Option<(i64, String, String)> {
    let rest = name.strip_suffix(".json")?;
    let (stamp, id) = rest.split_once("-switch-")?;
    let stamp = stamp.parse::<i64>().ok()?;
    if stamp <= 0 || uuid::Uuid::parse_str(id).ok()?.to_string() != id {
        return None;
    }
    let path = dir.join(name);
    let meta = path.symlink_metadata().ok()?;
    if !ordinary(&meta) || !meta.is_file() || meta.len() > 32 * 1024 * 1024 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let msg: Value = serde_json::from_slice(&bytes).ok()?;
    let client = msg["clientId"].as_str()?;
    let backup = &msg["backup"];
    if msg["action"] != "backup"
        || msg["reason"] != "switch"
        || msg["id"] != id
        || backup["binding"]["clientId"] != client
        || client.is_empty()
        || !backup["before"].is_array()
    {
        return None;
    }
    Some((stamp, client.to_owned(), hex::encode(Sha256::digest(bytes))))
}

fn candidates(dir: &Path, cut: i64) -> Result<BTreeMap<String, String>> {
    let mut candidates = BTreeMap::new();
    if !dir.try_exists()? {
        return Ok(candidates);
    }
    ensure!(
        ordinary(&dir.symlink_metadata()?) && dir.is_dir(),
        "备份路径不是普通目录，拒绝清理"
    );
    let mut newest: BTreeMap<String, (i64, String)> = BTreeMap::new();
    for file in fs::read_dir(dir)? {
        let Some(name) = file?.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if let Some((at, client, digest)) = backup_info(dir, &name) {
            let saved = newest.entry(client).or_default();
            if (at, &name) > (saved.0, &saved.1) {
                *saved = (at, name.clone())
            }
            if at < cut {
                candidates.insert(name, digest);
            }
        }
    }
    for (_, name) in newest.values() {
        candidates.remove(name);
    }
    Ok(candidates)
}

#[derive(Serialize, Default)]
struct Cleanup {
    days: i64,
    revision: i64,
    backups: BTreeMap<String, String>,
    snapshots: Vec<String>,
    operations: Vec<(String, Vec<u8>)>,
}

impl Cleanup {
    fn preview(db: &Connection, dir: &Path, days: i64) -> Result<Self> {
        ensure!(
            (0..=3650).contains(&days),
            "保留天数必须为 0 至 3650 的整数"
        );
        let mut plan = Self {
            days,
            revision: revision(db)?,
            ..Default::default()
        };
        if days == 0 {
            return Ok(plan);
        }
        let cutoff = now() - days * DAY;
        plan.snapshots = db
            .prepare(
                "SELECT id FROM snapshots WHERE reason!='手动备份' AND created_at<? AND rowid!=
             (SELECT max(rowid) FROM snapshots WHERE reason!='手动备份') ORDER BY rowid",
            )?
            .query_map([cutoff], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut st = db.prepare(
            "SELECT id,body FROM operations WHERE created_at<? AND body!='' ORDER BY revision",
        )?;
        let mut rows = st.query([cutoff])?;
        while let Some(row) = rows.next()? {
            let body: String = row.get(1)?;
            plan.operations
                .push((row.get(0)?, Sha256::digest(body).to_vec()));
        }
        plan.backups = candidates(dir, cutoff)?;
        Ok(plan)
    }
    fn token(&self) -> Result<String> {
        Ok(hex::encode(Sha256::digest(serde_json::to_vec(self)?)))
    }
    fn apply(&self, db: &Connection, dir: &Path) -> Result<()> {
        for id in &self.snapshots {
            db.execute(
                "DELETE FROM snapshots WHERE id=? AND reason!='手动备份'",
                [id],
            )?;
        }
        // Keep revision and operation IDs in their original table, even if
        // the last operation is very old. Identical retries remain a no-op.
        for (id, digest) in &self.operations {
            db.execute(
                "INSERT INTO operation_receipts(id,digest) VALUES(?,?)",
                params![id, digest],
            )?;
            db.execute("UPDATE operations SET body='' WHERE id=?", [id])?;
        }
        for (name, expected) in &self.backups {
            ensure!(
                ordinary(&dir.symlink_metadata()?)
                    && backup_info(dir, name).is_some_and(|(_, _, hash)| hash == *expected),
                "原生备份已变化，请重新预览"
            );
            fs::remove_file(dir.join(name)).context("无法清理过期原生备份")?;
        }
        db.execute(
            "UPDATE retention SET days=?,last_run=? WHERE id=1",
            params![self.days, now()],
        )?;
        Ok(())
    }
}

pub fn maintenance(app: &App, req: &Value) -> Result<Value> {
    let mut conn = app.db()?;
    let tx = conn.transaction()?;
    let dir = app.dir.join("native-backups");
    let plan = Cleanup::preview(&tx, &dir, req["days"].as_i64().context("请选择保留天数")?)?;
    let token = plan.token()?;
    if req["action"] == "cleanup" {
        ensure!(
            req["confirmed"] == true && req["revision"] == plan.revision && req["token"] == token,
            "请重新预览清理范围并确认"
        );
        plan.apply(&tx, &dir)?;
        tx.commit()?;
    }
    Ok(
        json!({"ok":true,"revision":plan.revision,"days":plan.days,"backups":plan.backups.len(),
        "snapshots":plan.snapshots.len(),"operations":plan.operations.len(),"token":token}),
    )
}

pub fn prune_due(app: &App) -> Result<()> {
    let mut conn = app.db()?;
    let (policy, last): (i64, i64) =
        conn.query_row("SELECT days,last_run FROM retention WHERE id=1", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
    if policy == 0 || now() - last < HOUR {
        return Ok(());
    }
    let dir = app.dir.join("native-backups");
    // Throttle failures too; a locked file must not cause a five-second spin.
    conn.execute("UPDATE retention SET last_run=? WHERE id=1", [now()])?;
    let tx = conn.transaction()?;
    Cleanup::preview(&tx, &dir, policy)?.apply(&tx, &dir)?;
    tx.commit()?;
    Ok(())
}
