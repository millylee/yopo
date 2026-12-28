//! One credential per destination. Explicit overrides retain the original per-space format.
use crate::{
    App,
    remote::{self, RemoteConfig},
    store::now,
};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

pub const LIBRARY_KEY: &str = "yopo.library";

pub fn configure(db: &mut Connection, id: Option<&str>, req: &Value) -> Result<()> {
    let val = |k: &str| req[k].as_str().unwrap_or("").to_string();
    let mut cfg = RemoteConfig {
        kind: val("kind"),
        endpoint: val("endpoint"),
        username: val("username"),
        password: val("password"),
        region: val("region"),
        bucket: val("bucket"),
    };
    let tx = db.transaction()?;
    if matches!(cfg.kind.as_str(), "local" | "inherit") {
        if let Some(id) = id {
            super::review::track_detach(&tx, id, &cfg.kind)?;
            let changed = tx.execute(
                "UPDATE sync SET kind=?1,endpoint='',username='',bucket='',region='',secret=X'',
                base=NULL,dirty=1,last_sync=NULL,error=NULL,conflict_tag=NULL
                WHERE space_id=?2 AND kind!=?1",
                params![cfg.kind, id],
            )?;
            ensure!(
                changed > 0
                    || tx
                        .prepare("SELECT 1 FROM spaces WHERE id=?")?
                        .exists([id])?,
                "找不到空间"
            );
        } else {
            ensure!(cfg.kind == "local", "默认存储不能继承自身");
            tx.execute("DELETE FROM default_sync", [])?;
            clear_inherited(&tx)?;
        }
    } else {
        ensure!(
            !cfg.username.is_empty() && !cfg.password.is_empty(),
            "请填写用户名及密钥"
        );
        if id.is_none() && cfg.kind == "webdav" {
            let mut dir = url::Url::parse(&cfg.endpoint).context("WebDAV 目录地址无效")?;
            dir.path_segments_mut()
                .map_err(|_| anyhow::anyhow!("WebDAV 目录地址无效"))?
                .pop_if_empty()
                .push("");
            cfg.endpoint = dir.to_string();
        }
        let endpoint = cfg.endpoint.clone();
        if id.is_none() {
            set_library_file(&mut cfg);
        }
        remote::validate(&cfg, id.unwrap_or(LIBRARY_KEY))?;
        let secret = super::protect(&tx, id, &cfg, None)?;
        if let Some(id) = id {
            tx.execute("DELETE FROM detached_copies WHERE space_id=?", [id])?;
            ensure!(
                tx.execute(
                    "UPDATE sync SET kind=?2,endpoint=?3,username=?4,bucket=?5,region=?6,secret=?7,
                base=CASE WHEN kind=?2 AND endpoint=?3 AND bucket=?5 AND username=?4 THEN base END,
                last_sync=NULL,error=NULL,conflict_tag=NULL,dirty=1 WHERE space_id=?1",
                    params![
                        id,
                        cfg.kind,
                        endpoint,
                        cfg.username,
                        cfg.bucket,
                        cfg.region,
                        secret
                    ]
                )? == 1,
                "找不到空间"
            );
        } else {
            let same=tx.prepare("SELECT 1 FROM default_sync WHERE kind=? AND endpoint=? AND username=? AND bucket=?")?
                .exists(params![cfg.kind,endpoint,cfg.username,cfg.bucket])?;
            if !same {
                clear_inherited(&tx)?;
            }
            tx.execute("INSERT OR REPLACE INTO default_sync(id,kind,endpoint,username,bucket,region,secret)
                VALUES(1,?,?,?,?,?,?)",params![cfg.kind,endpoint,cfg.username,cfg.bucket,cfg.region,secret])?;
        }
    }
    // A digest recorded for the previous destination or membership cannot
    // establish a common ancestor under the new settings.
    tx.execute("DELETE FROM pending_default_upload", [])?;
    tx.commit()?;
    Ok(())
}

fn clear_inherited(db: &Connection) -> Result<()> {
    db.execute("UPDATE sync SET base=NULL,last_sync=NULL,dirty=1,error=NULL,conflict_tag=NULL WHERE kind='inherit'",[])?;
    db.execute("DELETE FROM detached_copies", [])?;
    Ok(())
}

fn set_library_file(cfg: &mut RemoteConfig) {
    if cfg.kind == "webdav" {
        cfg.endpoint.push_str("yopo-library.json");
    }
}

pub fn load(db: &Connection, target: Option<&str>) -> Result<(RemoteConfig, Option<i64>)> {
    let sql = if target.is_none() {
        "SELECT kind,endpoint,username,bucket,region,secret,last_sync FROM default_sync WHERE id=1"
    } else {
        "SELECT kind,endpoint,username,bucket,region,secret,last_sync FROM sync
         WHERE space_id=? AND kind IN ('webdav','s3')"
    };
    let (mut cfg, secret, last) = db
        .query_row(sql, rusqlite::params_from_iter(target), |r| {
            Ok((
                RemoteConfig {
                    kind: r.get(0)?,
                    endpoint: r.get(1)?,
                    username: r.get(2)?,
                    bucket: r.get(3)?,
                    region: r.get(4)?,
                    password: String::new(),
                },
                r.get::<_, Vec<u8>>(5)?,
                r.get::<_, Option<i64>>(6)?,
            ))
        })
        .optional()?
        .context("请先配置同步存储")?;
    if target.is_none() {
        set_library_file(&mut cfg);
    }
    cfg.password = String::from_utf8(super::protect(db, target, &cfg, Some(&secret))?)?;
    Ok((cfg, last))
}

// One work item for the whole default library, no matter how many spaces changed.
pub fn due(app: &App) -> Result<Vec<Option<String>>> {
    let db = app.db()?;
    let mut st = db.prepare(
        "SELECT NULL FROM default_sync WHERE last_sync IS NULL OR last_sync<?1 OR EXISTS
          (SELECT 1 FROM sync WHERE kind='inherit' AND dirty=1 AND conflict_tag IS NULL)
        UNION ALL SELECT space_id FROM sync WHERE kind IN ('webdav','s3')
          AND conflict_tag IS NULL AND last_sync IS NOT NULL AND (last_sync<?1 OR dirty=1)",
    )?;
    Ok(st
        .query_map([now() - 180000], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}
