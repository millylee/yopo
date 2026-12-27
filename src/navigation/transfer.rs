//! Explicit, per-space transfers. Row membership is the deletion boundary:
//! absent nodes, changed URLs and moves never authorize removing a card.
//! The normal bookmark sync planner never reads or writes this object.
use super::{bump, check_versions, hash, media, revision};
use crate::{
    App,
    model::{PUBLIC, check_id},
    remote::{self, RemoteConfig},
    store, sync,
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use hmac::{Hmac, Mac};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Sha256;
use std::collections::{BTreeMap, HashSet};

const MAX_BYTES: usize = 20 * 1024 * 1024;
const MAX_IMAGES: usize = 2048;

#[derive(Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Card {
    description: String,
    icon: Option<String>,
    cover: Option<String>,
    screenshot: bool,
    preview: Option<bool>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Row {
    owner: String,
    url_hash: String,
    // Store the round-trip decimal string. Browser JSON serialization must
    // not round or otherwise change the archive checksum.
    rank: Option<String>,
    #[serde(default, skip_serializing_if = "Card::empty")]
    card: Card,
}
impl Card {
    fn empty(&self) -> bool {
        *self == Card::default()
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Manifest {
    schema: u8,
    space_id: String,
    rows: BTreeMap<String, Row>,
    images: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    manifest: Manifest,
    checksum: String,
}

fn valid_key(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl Manifest {
    fn new(space: &str) -> Self {
        Self {
            schema: 1,
            space_id: space.to_owned(),
            ..Default::default()
        }
    }
    fn keys(&self) -> HashSet<String> {
        self.rows
            .values()
            .flat_map(|row| [&row.card.icon, &row.card.cover])
            .flatten()
            .cloned()
            .collect()
    }
    fn archive(self) -> Result<Archive> {
        let data = serde_json::to_vec(&self)?;
        ensure!(
            data.len() + 100 <= MAX_BYTES
                && self.images.len() <= MAX_IMAGES
                && self.rows.len() <= 50_000,
            "展示备份超过上限"
        );
        Ok(Archive {
            manifest: self,
            checksum: hash(data),
        })
    }
}

fn decode(data: &[u8], space: &str) -> Result<Manifest> {
    ensure!(data.len() <= MAX_BYTES, "展示备份超过 20 MiB");
    let Archive {
        manifest: m,
        checksum,
    } = serde_json::from_slice(data).context("备份文件格式无效")?;
    ensure!(
        m.schema == 1
            && m.space_id == space
            && m.rows.len() <= 50_000
            && m.images.len() <= MAX_IMAGES,
        "备份空间、版本或条数不匹配"
    );
    ensure!(
        hash(serde_json::to_vec(&m)?) == checksum,
        "展示备份校验失败"
    );
    let mut icons = HashSet::new();
    for (id, row) in &m.rows {
        check_id(id)?;
        ensure!(
            valid_key(&row.url_hash)
                && (row.owner == space || (row.owner == PUBLIC && row.card.empty())),
            "不允许跨空间覆盖卡片"
        );
        if let Some(rank) = &row.rank {
            ensure!(
                rank.len() <= 340 && rank.parse::<f64>()?.is_finite(),
                "星标顺序无效"
            );
        }
        ensure!(
            row.card.description.chars().count() <= 240
                && !row.card.description.contains('\0')
                && (!row.card.screenshot || row.card.cover.is_some()),
            "展示配置无效"
        );
        if let Some(key) = &row.card.icon {
            icons.insert(key.as_str());
        }
    }
    let keys = m.keys();
    ensure!(keys.len() == m.images.len(), "图片引用与清单不匹配");
    for (key, encoded) in &m.images {
        ensure!(
            keys.contains(key) && encoded.len() <= 133_336,
            "备份图片引用或体积无效"
        );
        let bytes = STANDARD.decode(encoded)?;
        ensure!(hash(&bytes) == *key, "备份图片校验失败");
        media::validate_archive(&bytes, icons.contains(key.as_str())).context("备份缩略图无效")?;
    }
    Ok(m)
}

fn synced(db: &Connection, space: &str) -> Result<bool> {
    Ok(db
        .prepare(
            "SELECT 1 FROM sync s JOIN default_sync d ON d.id=1
        WHERE s.space_id=? AND s.kind='inherit' AND s.last_sync IS NOT NULL
        AND d.last_sync IS NOT NULL AND s.base IS NOT NULL AND s.dirty=0
        AND s.conflict_tag IS NULL AND s.error IS NULL AND d.error IS NULL",
        )?
        .exists([space])?)
}

fn check_scope(db: &Connection, req: &Value, space: &str, cloud: bool) -> Result<bool> {
    check_versions(db, req)?;
    ensure!(
        db.prepare("SELECT 1 FROM spaces WHERE id=?")?
            .exists([space])?,
        "空间不存在"
    );
    let builtin = !store::public_conflict(db)?;
    ensure!(space != PUBLIC || builtin, "公共空间标识冲突");
    if cloud {
        ensure!(
            db.prepare("SELECT 1 FROM app_preferences WHERE id=1 AND sync_paused=0")?
                .exists([])?
                && synced(db, space)?,
            "请先恢复同步并完成当前空间的默认书签库同步"
        );
    }
    Ok(builtin && (!cloud || synced(db, PUBLIC)?))
}

fn local(db: &Connection, space: &str, public: bool) -> Result<Manifest> {
    let mut m = Manifest::new(space);
    let mut st = db.prepare(
        "SELECT id,space_id,url FROM nodes WHERE kind='bookmark' AND deleted_at IS NULL
        AND (space_id=? OR (? AND space_id='public'))",
    )?;
    let mut rows = st.query(params![space, public])?;
    while let Some(row) = rows.next()? {
        m.rows.insert(
            row.get(0)?,
            Row {
                owner: row.get(1)?,
                url_hash: hash(row.get_ref(2)?.as_str()?),
                rank: None,
                card: Card::default(),
            },
        );
    }
    let mut st = db.prepare(
        "SELECT node_id,url_hash,description,preview,icon,cover,screenshot
        FROM navigation_cards WHERE space_id=?",
    )?;
    let mut rows = st.query([space])?;
    while let Some(row) = rows.next()? {
        if let Some(entry) = m.rows.get_mut(row.get_ref(0)?.as_str()?)
            && entry.owner == space
            && entry.url_hash == row.get_ref(1)?.as_str()?
        {
            entry.card = Card {
                description: row.get(2)?,
                preview: row.get(3)?,
                icon: row.get(4)?,
                cover: row.get(5)?,
                screenshot: row.get(6)?,
            };
        }
    }
    let mut st =
        db.prepare("SELECT node_id,url_hash,owner,rank FROM navigation_pins WHERE space_id=?")?;
    let mut rows = st.query([space])?;
    while let Some(row) = rows.next()? {
        if let Some(entry) = m.rows.get_mut(row.get_ref(0)?.as_str()?)
            && entry.owner == row.get_ref(2)?.as_str()?
            && entry.url_hash == row.get_ref(1)?.as_str()?
        {
            entry.rank = Some(row.get::<_, f64>(3)?.to_string());
        }
    }
    Ok(m)
}

fn add_local_images(db: &Connection, m: &mut Manifest) -> Result<()> {
    let keys = m.keys();
    ensure!(keys.len() <= MAX_IMAGES, "展示图片过多");
    let mut total = 0;
    let mut st = db.prepare("SELECT data FROM navigation_assets WHERE key=?")?;
    for key in keys {
        if m.images.contains_key(&key) {
            continue;
        }
        let bytes: Vec<u8> = st
            .query_row([&key], |row| row.get(0))
            .context("本地图片缺失，请重新设置")?;
        ensure!(hash(&bytes) == key, "本地图片校验失败");
        let encoded = STANDARD.encode(bytes);
        total += encoded.len();
        ensure!(total <= MAX_BYTES, "展示备份超过 20 MiB");
        m.images.insert(key, encoded);
    }
    Ok(())
}

// Include empty rows so a confirmed replacement can clear an existing setting.
// Preserve the destination cover whenever screenshots were not authorized.
fn merge(
    source: &Manifest,
    dest: &mut Manifest,
    add: bool,
    screenshots: bool,
) -> (Value, Vec<String>) {
    let mut changed = Vec::new();
    let (mut cards, mut pins, mut conflicts, mut removed, mut skipped) = (0, 0, 0, 0, 0);
    let mut images = HashSet::new();
    for (id, incoming) in &source.rows {
        let existing = dest.rows.get(id);
        // Only an explicitly confirmed upload of the synchronized owner may
        // replace an obsolete URL. Never carry a cover across that boundary.
        let new_url = existing.is_some_and(|r| r.url_hash != incoming.url_hash);
        let replace_url = add
            && incoming.owner == source.space_id
            && (screenshots || existing.is_none_or(|r| !r.card.screenshot));
        if (!add && existing.is_none())
            || existing.is_some_and(|r| r.owner != incoming.owner)
            || (new_url && !replace_url)
        {
            if incoming.rank.is_some()
                || !incoming.card.empty()
                || existing.is_some_and(|r| r.rank.is_some() || !r.card.empty())
            {
                skipped += 1;
            }
            continue;
        }
        let mut row = incoming.clone();
        let blank = Card::default();
        let before = existing.map_or(&blank, |r| &r.card);
        if !screenshots && (before.screenshot || row.card.screenshot) {
            let retained = if new_url { &blank } else { before };
            if row.card.cover != retained.cover {
                skipped += 1;
            }
            row.card.cover.clone_from(&retained.cover);
            row.card.screenshot = retained.screenshot;
        }
        if !row.card.empty() {
            cards += 1;
        }
        if row.rank.is_some() {
            pins += 1;
        }
        images.extend(
            [row.card.icon.clone(), row.card.cover.clone()]
                .into_iter()
                .flatten(),
        );
        if existing == Some(&row) {
            continue;
        }
        if !before.empty() && (new_url || before != &row.card) {
            if row.card.empty() {
                removed += 1;
            } else {
                conflicts += 1;
            }
        }
        if let Some(old) = existing
            && old.rank.is_some()
            && (new_url || old.rank != row.rank)
        {
            if row.rank.is_none() {
                removed += 1;
            } else {
                conflicts += 1;
            }
        }
        changed.push(id.clone());
        dest.rows.insert(id.clone(), row);
    }
    (
        json!({"ok":true,"cards":cards,"pins":pins,"images":images.len(),
        "skipped":skipped,"conflicts":conflicts,"removed":removed}),
        changed,
    )
}

fn apply(
    db: &Connection,
    m: &Manifest,
    changed: &[String],
    images: &BTreeMap<String, String>,
) -> Result<()> {
    let mut used = HashSet::new();
    for id in changed {
        let row = &m.rows[id];
        if row.owner == m.space_id {
            let card = &row.card;
            for key in [&card.icon, &card.cover].into_iter().flatten() {
                if used.insert(key)
                    && let Some(data) = images.get(key)
                {
                    media::put(db, &STANDARD.decode(data)?)?;
                }
            }
            db.execute("INSERT INTO navigation_cards(node_id,space_id,url_hash,description,preview,icon,cover,screenshot)
                VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(node_id,space_id,url_hash) DO UPDATE SET
                description=excluded.description,preview=excluded.preview,icon=excluded.icon,
                cover=excluded.cover,screenshot=excluded.screenshot",
                params![id,row.owner,row.url_hash,card.description,card.preview,card.icon,card.cover,card.screenshot])?;
        }
        let rank = row.rank.as_ref().map(|n| n.parse::<f64>()).transpose()?;
        super::pin(
            db,
            &json!({"spaceId":m.space_id,"rank":rank}),
            id,
            &row.owner,
            &row.url_hash,
        )?;
    }
    if !changed.is_empty() {
        media::collect_unused(db)?;
        bump(db)?;
    }
    Ok(())
}

fn destination(db: &Connection, space: &str) -> Result<RemoteConfig> {
    let (mut config, _) = sync::load_config(db, None)?;
    if config.kind == "webdav" {
        config.endpoint = url::Url::parse(&config.endpoint)?
            .join(&format!("yopo-nav-v1-{space}.json"))?
            .to_string();
        ensure!(
            !db.prepare("SELECT 1 FROM sync WHERE kind='webdav' AND endpoint=?")?
                .exists([&config.endpoint])?,
            "展示备份路径已被独立空间占用"
        );
    }
    Ok(config)
}

pub async fn handle(app: &App, req: &Value) -> Result<Value> {
    let space = req["spaceId"].as_str().context("请选择空间")?;
    check_id(space)?;
    let mode = req["mode"].as_str().context("缺少传输模式")?;
    let screenshots = req["screenshots"].as_bool().context("请确认截图范围")?;
    let cloud = matches!(mode, "upload" | "download");
    ensure!(cloud || matches!(mode, "export" | "import"), "传输模式无效");
    ensure!(
        (mode == "import") == req.get("archive").is_some(),
        "请检查导入文件"
    );
    let confirmed = req.get("confirmed").is_some();
    ensure!(
        if confirmed {
            req["confirmed"] == true && mode != "export" && req["token"].is_string()
        } else {
            req.get("token").is_none()
        },
        "请先预览"
    );
    // Serialize transfer memory usage, and pin the provider configuration while
    // an explicit cloud operation runs. No database lock spans network I/O.
    static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _permit = BUSY.try_lock().context("已有展示备份任务在运行")?;
    let _sync = if cloud {
        Some(app.sync_lock.lock().await)
    } else {
        None
    };
    let (mut here, config) = {
        let db = app.db()?;
        let public = check_scope(&db, req, space, cloud)?;
        (
            local(&db, space, public)?,
            cloud.then(|| destination(&db, space)).transpose()?,
        )
    };
    let object = format!("yopo.nav.v1.{space}");
    let (etag, body) = if let Some(cfg) = &config {
        match remote::get(cfg, &object).await? {
            Some((etag, data)) => (Some(etag), Some(data)),
            None if mode == "download" => bail!("云端还没有此空间的展示备份"),
            None => (None, None),
        }
    } else if mode == "import" {
        (None, Some(serde_json::to_vec(&req["archive"])?))
    } else {
        (None, None)
    };
    // Bind the preview to both contents, exact object ETag, provider account,
    // scope, options and both independent revisions. A restart invalidates it.
    let mut mac = Hmac::<Sha256>::new_from_slice(app.session.key.as_bytes())?;
    mac.update(&serde_json::to_vec(&(
        mode,
        space,
        screenshots,
        &req["revision"],
        &req["navigationRevision"],
        &here,
        &etag,
        body.as_ref().map(hash),
    ))?);
    if let Some(c) = &config {
        mac.update(&serde_json::to_vec(&(
            &c.kind,
            &c.endpoint,
            &c.username,
            &c.bucket,
            &c.region,
            &c.password,
        ))?);
    }
    let token = hex::encode(mac.finalize().into_bytes());
    if confirmed {
        ensure!(
            req["token"] == token,
            "展示数据或远端文件已改变，请重新预览"
        );
    }
    let mut there = if let Some(data) = body {
        let sid = space.to_owned();
        tokio::task::spawn_blocking(move || decode(&data, &sid)).await??
    } else {
        Manifest::new(space)
    };
    let send = matches!(mode, "upload" | "export");
    let (mut result, changed) = if send {
        merge(&here, &mut there, true, screenshots)
    } else {
        merge(&there, &mut here, false, screenshots)
    };
    result["navigationRevision"] = req["navigationRevision"].clone();
    if send {
        let keys = there.keys();
        there.images.retain(|k, _| keys.contains(k));
        {
            let db = app.db()?;
            check_scope(&db, req, space, cloud)?;
            add_local_images(&db, &mut there)?;
        }
        let archive = there.archive()?;
        if mode == "export" {
            result["archive"] = serde_json::to_value(archive)?;
            return Ok(result);
        }
        if confirmed {
            let cfg = config.as_ref().context("缺少云端配置")?;
            let bytes = serde_json::to_vec(&archive)?;
            check_scope(&*app.db()?, req, space, true)?;
            remote::put(cfg, &object, etag.as_deref(), bytes).await?;
        }
    } else if confirmed {
        let mut db = app.db()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        check_scope(&tx, req, space, cloud)?;
        apply(&tx, &here, &changed, &there.images)?;
        result["navigationRevision"] = json!(revision(&tx)?);
        tx.commit()?;
    } else {
        check_scope(&*app.db()?, req, space, cloud)?;
    }
    if !confirmed {
        result["token"] = json!(token);
    }
    Ok(result)
}
