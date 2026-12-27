//! Independent presentation records, local unless explicitly transferred. Never write the tree,
//! operations log, cloud checkpoints or library snapshots from this module.
use crate::{App, model::PUBLIC, store};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, TransactionBehavior, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub mod extension;
mod media;
pub mod site;
pub mod transfer;

fn hash(bytes: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub fn revision(db: &Connection) -> Result<i64> {
    Ok(db.query_row(
        "SELECT revision FROM navigation_state WHERE id=1",
        [],
        |r| r.get(0),
    )?)
}

fn bump(db: &Connection) -> Result<i64> {
    db.execute(
        "UPDATE navigation_state SET revision=revision+1 WHERE id=1",
        [],
    )?;
    revision(db)
}

fn check_versions(db: &Connection, req: &Value) -> Result<()> {
    ensure!(
        req["revision"].as_i64() == Some(store::revision(db)?)
            && req["navigationRevision"].as_i64() == Some(revision(db)?),
        "书签或导航设置已更改，请刷新后重试"
    );
    Ok(())
}

fn bookmark(db: &Connection, id: &str) -> Result<(String, String)> {
    db.query_row(
        "SELECT space_id,url FROM nodes WHERE id=? AND kind='bookmark' AND deleted_at IS NULL",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .context("书签已不存在或已移入回收站")
}

fn metadata(db: &Connection) -> Result<Value> {
    let mut items = Vec::new();
    let mut st = db.prepare("SELECT node_id,url_hash,url,description,preview,icon,cover,auto_icon
        FROM navigation_items WHERE description!='' OR preview IS NOT NULL OR icon IS NOT NULL OR cover IS NOT NULL")?;
    let mut rows = st.query([])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(1)? != hash(row.get_ref(2)?.as_str()?) {
            continue;
        }
        let mut item = json!({"id":row.get::<_,String>(0)?});
        let description: String = row.get(3)?;
        if !description.is_empty() {
            item["description"] = json!(description);
        }
        if let Some(preview) = row.get::<_, Option<bool>>(4)? {
            item["preview"] = json!(preview);
        }
        if let Some(key) = row.get::<_, Option<String>>(5)? {
            item["icon"] = json!(key);
            if row.get::<_, bool>(7)? {
                item["autoIcon"] = json!(true);
            }
        }
        if let Some(key) = row.get::<_, Option<String>>(6)? {
            item["cover"] = json!(key);
        }
        items.push(item);
    }
    let mut pins = Vec::new();
    let mut st = db.prepare(
        "SELECT p.space_id,p.node_id,p.rank,p.url_hash,n.url
        FROM navigation_pins p JOIN nodes n ON n.id=p.node_id AND n.space_id=p.owner
        WHERE n.kind='bookmark' AND n.deleted_at IS NULL
          AND (p.space_id=p.owner OR p.owner IN (SELECT id FROM builtin_spaces))
        ORDER BY p.space_id,p.rank,p.node_id",
    )?;
    let mut rows = st.query([])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(3)? == hash(row.get_ref(4)?.as_str()?) {
            pins.push(json!({"spaceId":row.get::<_,String>(0)?,"id":row.get::<_,String>(1)?,"rank":row.get::<_,f64>(2)?}));
        }
    }
    Ok(
        json!({"ok":true,"revision":store::revision(db)?,"navigationRevision":revision(db)?,"items":items,"pins":pins}),
    )
}

fn images(db: &Connection, req: &Value) -> Result<Value> {
    let requests = req["images"].as_array().context("缺少图片列表")?;
    ensure!(
        (1..=8).contains(&requests.len()),
        "每批可读取 1 至 8 张图片"
    );
    let mut images = Vec::new();
    let mut seen = HashSet::new();
    let mut st = db.prepare(
        "SELECT 1 FROM navigation_items WHERE node_id=?1 AND url_hash=?2
        AND CASE ?3 WHEN 'icon' THEN icon WHEN 'cover' THEN cover END=?4",
    )?;
    for image in requests {
        let id = image["id"].as_str().context("缺少书签 ID")?;
        let kind = image["kind"].as_str().context("缺少图片类型")?;
        let key = image["key"].as_str().context("缺少图片版本")?;
        ensure!(matches!(kind, "icon" | "cover"), "图片类型无效");
        if !seen.insert((id, kind, key)) {
            continue;
        }
        let Ok((_, url)) = bookmark(db, id) else {
            continue;
        };
        if st.exists(params![id, hash(url), kind, key])?
            && let Some(data) = media::get(db, key)?
        {
            images.push(json!({"id":id,"kind":kind,"key":key,"data":data}));
        }
    }
    Ok(json!({"ok":true,"images":images}))
}

fn pin(db: &Connection, pin: &Value, id: &str, owner: &str, url_hash: &str) -> Result<()> {
    let space = pin["spaceId"].as_str().context("缺少星标所属空间")?;
    ensure!(
        (owner == space || (owner == PUBLIC && !store::public_conflict(db)?))
            && db
                .prepare("SELECT 1 FROM spaces WHERE id=?")?
                .exists([space])?,
        "星标只能引用本空间或公共空间的书签"
    );
    let rank = pin.get("rank").context("缺少星标顺序")?;
    if rank.is_null() {
        db.execute(
            "DELETE FROM navigation_pins WHERE space_id=? AND node_id=? AND owner=? AND url_hash=?",
            params![space, id, owner, url_hash],
        )?;
    } else {
        let rank = rank
            .as_f64()
            .filter(|r| r.is_finite())
            .context("星标顺序无效")?;
        db.execute(
            "INSERT INTO navigation_pins(space_id,node_id,owner,url_hash,rank) VALUES(?,?,?,?,?)
            ON CONFLICT(space_id,node_id,owner,url_hash) DO UPDATE SET rank=excluded.rank",
            params![space, id, owner, url_hash, rank],
        )?;
    }
    Ok(())
}

#[derive(Default)]
struct Uploads {
    icon: Option<Vec<u8>>,
    cover: Option<Vec<u8>>,
}

async fn uploads(req: &Value) -> Result<Uploads> {
    let input = |name: &str| {
        req.get(name)
            .filter(|v| !v.is_null())
            .map(|v| v.as_str().context("请上传有效图片"))
            .transpose()
    };
    let icon = input("icon")?;
    let cover = input("cover")?;
    if icon.is_none() && cover.is_none() {
        return Ok(Uploads::default());
    }
    // Never hold the database lock while decoding. Limit simultaneous
    // decodes even when multiple browser windows save at once.
    static DECODERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = DECODERS.try_acquire().context("正在处理图片，请稍后重试")?;
    let (icon, cover) = (icon.map(str::to_owned), cover.map(str::to_owned));
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        Ok(Uploads {
            icon: icon.map(|v| media::upload(&v, true)).transpose()?,
            cover: cover.map(|v| media::upload(&v, false)).transpose()?,
        })
    })
    .await?
}

fn save(db: &Connection, req: &Value, images: Uploads) -> Result<()> {
    let id = req["id"].as_str().context("缺少书签 ID")?;
    let (owner, url) = bookmark(db, id)?;
    let fingerprint = hash(url);
    if let Some(value) = req.get("pin") {
        pin(db, value, id, &owner, &fingerprint)?;
    }
    let description = req
        .get("description")
        .map(|value| value.as_str().map(str::trim).context("简介无效"))
        .transpose()?;
    if let Some(text) = description {
        ensure!(
            text.chars().count() <= 240 && !text.contains('\0'),
            "简介限 240 个字符"
        );
    }
    let preview = req
        .get("preview")
        .filter(|v| !v.is_null())
        .map(|v| v.as_bool().context("预览设置无效"))
        .transpose()?;
    let has_preview = req.get("preview").is_some();
    let has_icon = req.get("icon").is_some();
    let has_cover = req.get("cover").is_some();
    if description.is_none() && !has_preview && !has_icon && !has_cover {
        ensure!(req.get("pin").is_some(), "没有要保存的导航设置");
        return Ok(());
    }
    let icon = images.icon.map(|data| media::put(db, &data)).transpose()?;
    let cover = images.cover.map(|data| media::put(db, &data)).transpose()?;
    db.execute(
        "INSERT OR IGNORE INTO navigation_cards(node_id,space_id,url_hash) VALUES(?,?,?)",
        params![id, owner, fingerprint],
    )?;
    db.execute(
        "UPDATE navigation_cards SET description=coalesce(?1,description),
        preview=CASE WHEN ?2 THEN ?3 ELSE preview END,
        icon=CASE WHEN ?4 THEN ?5 ELSE icon END,
        auto_icon=CASE WHEN ?4 AND ?5 IS NULL THEN NULL ELSE auto_icon END,
        cover=CASE WHEN ?6 THEN ?7 ELSE cover END,
        screenshot=CASE WHEN ?6 THEN 0 ELSE screenshot END
        WHERE node_id=?8 AND space_id=?9 AND url_hash=?10",
        params![
            description,
            has_preview,
            preview,
            has_icon,
            icon,
            has_cover,
            cover,
            id,
            owner,
            fingerprint
        ],
    )?;
    if has_icon || has_cover {
        media::collect_unused(db)?;
    }
    Ok(())
}

pub async fn web(app: &App, req: &Value) -> Result<Value> {
    let clear = match req["action"].as_str() {
        Some("navigationMeta") => return metadata(&*app.db()?),
        Some("navigationImages") => return images(&*app.db()?, req),
        Some("navigationSave") => false,
        Some("navigationClearCache") => true,
        _ => bail!("未知操作"),
    };
    check_versions(&*app.db()?, req)?;
    let images = if clear {
        Uploads::default()
    } else {
        uploads(req).await?
    };
    let mut db = app.db()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    check_versions(&tx, req)?;
    if clear {
        tx.execute("DELETE FROM navigation_cache", [])?;
        media::collect_unused(&tx)?;
    } else {
        save(&tx, req, images)?;
    }
    let revision = bump(&tx)?;
    tx.commit()?;
    Ok(json!({"ok":true,"navigationRevision":revision}))
}
