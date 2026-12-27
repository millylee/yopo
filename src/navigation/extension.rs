//! Native Messaging only. Neither operation may start the daemon or queue
//! work: the browser's active page and the stored bookmark must still agree.
use super::{
    App, Connection, Context, HashSet, Result, TransactionBehavior, Value, bookmark, bump,
    check_versions, ensure, hash, json, media, params, revision, store, uploads,
};
use rusqlite::OptionalExtension;
use url::Url;

pub fn offline(db: &Connection, req: &Value) -> Result<Value> {
    ensure!(
        req["revision"].as_i64() == Some(store::revision(db)?),
        "请重新载入书签"
    );
    let ids = req["ids"].as_array().context("缺少书签列表")?;
    ensure!((1..=8).contains(&ids.len()), "每批可读取 1 至 8 条书签");
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    let mut st =
        db.prepare("SELECT description,icon FROM navigation_items WHERE node_id=? AND url_hash=?")?;
    for id in ids {
        let id = id.as_str().context("书签 ID 无效")?;
        ensure!(seen.insert(id), "重复的书签");
        let Ok((space, url)) = bookmark(db, id) else {
            continue;
        };
        let mut item = json!({"id":id,"spaceId":space,"url":url});
        if let Some((description, key)) = st
            .query_row(params![id, hash(url)], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
            })
            .optional()?
        {
            if !description.is_empty() {
                item["description"] = json!(description);
            }
            if let Some(key) = key
                && let Some(data) = media::get(db, &key)?
            {
                item["icon"] = json!(data);
            }
        }
        items.push(item);
    }
    let result = json!({"ok":true,"navigationRevision":revision(db)?,"items":items});
    ensure!(
        serde_json::to_vec(&result)?.len() < 850_000,
        "请缩小读取范围"
    );
    Ok(result)
}

pub async fn capture(app: &App, req: &Value) -> Result<Value> {
    let id = req["id"].as_str().context("缺少书签 ID")?;
    let check = |db: &Connection| -> Result<(String, String)> {
        check_versions(db, req)?;
        let (space, url) = bookmark(db, id)?;
        ensure!(
            req["spaceId"] == space && req["url"] == url,
            "截图与书签不匹配"
        );
        let parsed = Url::parse(&url)?;
        ensure!(
            matches!(parsed.scheme(), "https" | "http")
                && parsed.username().is_empty()
                && parsed.password().is_none()
                && parsed.has_host()
                && !url.contains(char::is_whitespace)
                && !url.contains('\\')
                && url.split_once("://").is_some_and(|(_, tail)| !tail
                    .split(['/', '?', '#'])
                    .next()
                    .unwrap_or("")
                    .contains('@')),
            "此页面不支持截图"
        );
        Ok((space, hash(url)))
    };
    check(&*app.db()?)?;
    ensure!(req.get("icon").is_none(), "截图只能用作封面");
    let data = uploads(req).await?.cover.context("缺少截图")?;
    let mut db = app.db()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (space, fingerprint) = check(&tx)?;
    let key = media::put(&tx, &data)?;
    tx.execute(
        "INSERT INTO navigation_cards(node_id,space_id,url_hash,cover,screenshot) VALUES(?,?,?,?,1)
        ON CONFLICT(node_id,space_id,url_hash) DO UPDATE SET cover=excluded.cover,screenshot=1",
        params![id, space, fingerprint, key],
    )?;
    media::collect_unused(&tx)?;
    let revision = bump(&tx)?;
    tx.commit()?;
    Ok(json!({"ok":true,"navigationRevision":revision}))
}
