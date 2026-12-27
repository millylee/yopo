//! Confirmed public HTTPS requests only. Persist automatic site icons
//! separately from personal uploads. Page previews are returned for review.
use super::{bookmark, bump, hash, media, revision};
use crate::{App, links, store};
use anyhow::{Context, Result, bail, ensure};
use html5ever::tokenizer::{
    BufferQueue, StartTag, Token, TokenSink, TokenSinkResult, Tokenizer, states,
};
use image::ImageFormat;
use reqwest::Client;
use rusqlite::{Connection, TransactionBehavior, params};
use serde_json::{Value, json};
use sha2::Digest;
use std::{cell::RefCell, time::Duration};
use tokio::time::timeout;
use url::Url;

fn public_page(raw: &str) -> Option<Url> {
    let authority = raw.split_once("://")?.1.split(['/', '?', '#']).next()?;
    if authority.is_empty()
        || authority.contains(['@', ':'])
        || raw.contains('\\')
        || raw.contains(char::is_whitespace)
    {
        return None;
    }
    let url = links::public_link(raw)?;
    (url.scheme() == "https" && url.query().is_none()).then_some(url)
}

fn same_origin(page: &Url, raw: &str) -> Option<Url> {
    let url = page.join(raw).ok()?;
    if url.origin() != page.origin() {
        return None;
    }
    public_page(url.as_str())
}

#[derive(Default)]
struct Preview {
    description: Option<String>,
    image: Option<String>,
}

#[derive(Default)]
struct Head(RefCell<Preview>);

impl TokenSink for Head {
    type Handle = ();
    fn process_token(&self, token: Token, _: u64) -> TokenSinkResult<()> {
        if let Token::TagToken(tag) = token {
            match (tag.kind, tag.name.as_ref()) {
                (StartTag, "script") => return TokenSinkResult::RawData(states::ScriptData),
                (StartTag, "style" | "noscript" | "title" | "template") => {
                    return TokenSinkResult::RawData(states::Rawtext);
                }
                (StartTag, "body") | (html5ever::tokenizer::EndTag, "head") => {
                    return TokenSinkResult::Plaintext;
                }
                (StartTag, "meta") => {
                    let attr = |name: &str| {
                        tag.attrs
                            .iter()
                            .find(|a| a.name.local.as_ref() == name)
                            .map(|a| a.value.trim())
                    };
                    let mut preview = self.0.borrow_mut();
                    if let Some(value) = attr("content").filter(|v| !v.is_empty()) {
                        match attr("property")
                            .or_else(|| attr("name"))
                            .unwrap_or_default()
                            .to_ascii_lowercase()
                            .as_str()
                        {
                            "description" | "og:description" if preview.description.is_none() => {
                                preview.description = Some(
                                    value
                                        .chars()
                                        .filter(|ch| !ch.is_control())
                                        .take(240)
                                        .collect(),
                                );
                            }
                            "og:image" if preview.image.is_none() && value.len() <= 4096 => {
                                preview.image = Some(value.to_owned())
                            }
                            _ => {}
                        }
                    }
                }
                _ => {}
            }
        }
        TokenSinkResult::Continue
    }
}

fn parse(source: &[u8]) -> Preview {
    let input = BufferQueue::default();
    input.push_back(String::from_utf8_lossy(source).as_ref().into());
    let tokenizer = Tokenizer::new(Head::default(), Default::default());
    let _ = tokenizer.feed(&input);
    tokenizer.end();
    tokenizer.sink.0.into_inner()
}

async fn read(client: &Client, url: Url, max: usize) -> Result<(String, Vec<u8>)> {
    let mut response = client.get(url).send().await?;
    ensure!(
        response.status() == reqwest::StatusCode::OK
            && response.content_length().is_none_or(|n| n <= max as u64),
        "读取失败"
    );
    let ty = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(data.len() + chunk.len() <= max, "内容过大");
        data.extend_from_slice(&chunk);
    }
    Ok((ty, data))
}

fn decode(ty: &str, data: &[u8], icon: bool) -> Result<Vec<u8>> {
    let format = match ty {
        "image/png" => ImageFormat::Png,
        "image/jpeg" => ImageFormat::Jpeg,
        "image/webp" => ImageFormat::WebP,
        "image/x-icon" | "image/vnd.microsoft.icon" | "image/ico" if icon => ImageFormat::Ico,
        _ => bail!("不支持的图片类型"),
    };
    media::thumbnail(data, format, icon)
}

async fn picture(client: &Client, url: Url, icon: bool) -> Result<Vec<u8>> {
    let (ty, data) = read(client, url, if icon { 512 * 1024 } else { 2 * 1024 * 1024 }).await?;
    tokio::task::spawn_blocking(move || decode(&ty, &data, icon)).await?
}

async fn preview(client: &Client, page: Url) -> Result<Value> {
    let (ty, data) = read(client, page.clone(), 256 * 1024).await?;
    ensure!(ty == "text/html", "不是网页");
    let parsed = tokio::task::spawn_blocking(move || parse(&data)).await?;
    let mut result = json!({});
    if let Some(text) = parsed.description.filter(|s| !s.is_empty()) {
        result["description"] = json!(text);
    }
    if let Some(raw) = parsed.image
        && let Some(url) = same_origin(&page, &raw)
        && let Ok(bytes) = picture(client, url, false).await
    {
        result["cover"] = json!(media::data_url(&bytes));
    }
    ensure!(
        result["description"].is_string() || result["cover"].is_string(),
        "无预览"
    );
    Ok(result)
}

// Build once per tree revision. A thousand distinct sites should not require
// one thousand complete scans of the bookmark tree.
fn index_sites(db: &Connection) -> Result<()> {
    let rev = store::revision(db)?;
    db.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS site_index(site TEXT,node TEXT,owner TEXT,hash TEXT);
        CREATE INDEX IF NOT EXISTS temp.site_lookup ON site_index(site);
        CREATE TEMP TABLE IF NOT EXISTS site_version(revision INTEGER)",
    )?;
    if db
        .prepare("SELECT 1 FROM site_version WHERE revision=?")?
        .exists([rev])?
    {
        return Ok(());
    }
    db.execute_batch("DELETE FROM site_index; DELETE FROM site_version")?;
    let mut source = db.prepare(
        "SELECT id,space_id,url FROM nodes WHERE kind='bookmark' AND deleted_at IS NULL",
    )?;
    let mut rows = source.query([])?;
    let mut insert = db.prepare("INSERT INTO site_index VALUES(?,?,?,?)")?;
    while let Some(row) = rows.next()? {
        let raw = row.get_ref(2)?.as_str()?;
        if let Some(url) = public_page(raw) {
            insert.execute(params![
                url.host_str(),
                row.get_ref(0)?.as_str()?,
                row.get_ref(1)?.as_str()?,
                hash(raw)
            ])?;
        }
    }
    db.execute("INSERT INTO site_version VALUES(?)", [rev])?;
    Ok(())
}

fn attach(db: &Connection, host: &str, bytes: Option<&[u8]>) -> Result<()> {
    index_sites(db)?;
    let key = hash(host);
    if let Some(data) = bytes {
        let asset = media::put(db, data)?;
        db.execute(
            "INSERT OR REPLACE INTO navigation_cache(key,asset,updated_at) VALUES(?,?,?)",
            params![key, asset, store::now()],
        )?;
        let evicted=db.execute("DELETE FROM navigation_cache WHERE key IN (
            SELECT key FROM navigation_cache ORDER BY updated_at DESC,rowid DESC LIMIT -1 OFFSET 1500
        )",[])?;
        if evicted > 0 {
            media::collect_unused(db)?;
        }
    }
    let changed = db.execute(
        "INSERT INTO navigation_cards(node_id,space_id,url_hash,auto_icon)
        SELECT node,owner,hash,?1 FROM site_index WHERE site=?2
        ON CONFLICT(node_id,space_id,url_hash) DO UPDATE SET auto_icon=excluded.auto_icon
        WHERE auto_icon IS NOT excluded.auto_icon",
        params![key, host],
    )?;
    if bytes.is_some() || changed > 0 {
        bump(db)?;
    }
    Ok(())
}

fn target(db: &Connection, req: &Value) -> Result<Option<Url>> {
    ensure!(
        req["revision"].as_i64() == Some(store::revision(db)?),
        "书签已变化，请重新确认"
    );
    let (_, raw) = bookmark(db, req["id"].as_str().context("缺少书签 ID")?)?;
    Ok(public_page(&raw))
}

async fn run(app: &App, req: &Value) -> Result<Option<Value>> {
    let Some(page) = target(&*app.db()?, req)? else {
        return Ok(None);
    };
    let host = page.host_str().context("无效域名")?;
    let icon = req["kind"] == "icon";
    // A host always goes to the same queue. Concurrent duplicate confirmations
    // reuse the first successful result. At most four outbound jobs in total.
    static SLOTS: [tokio::sync::Mutex<()>; 4] = [const { tokio::sync::Mutex::const_new(()) }; 4];
    let slot = sha2::Sha256::digest(host)[0] as usize % SLOTS.len();
    let _guard = SLOTS[slot].lock().await;
    {
        let mut db = app.db()?;
        ensure!(target(&db, req)?.as_ref() == Some(&page), "书签已变更");
        if icon && db.prepare("SELECT 1 FROM navigation_cache k JOIN navigation_assets a ON k.asset=a.key WHERE k.key=?")?.exists([hash(host)])? {
            let tx=db.transaction()?;
            attach(&tx,host,None)?;
            tx.commit()?;
            return Ok(Some(json!({})));
        }
    }
    let Some(client) = links::pinned_client(&page).await? else {
        return Ok(None);
    };
    if icon {
        let data = picture(&client, page.join("/favicon.ico")?, true).await?;
        let mut db = app.db()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure!(target(&tx, req)?.as_ref() == Some(&page), "书签已变更");
        attach(&tx, host, Some(&data))?;
        tx.commit()?;
        Ok(Some(json!({})))
    } else {
        let result = preview(&client, page.clone()).await?;
        ensure!(
            target(&*app.db()?, req)?.as_ref() == Some(&page),
            "书签已变更"
        );
        Ok(Some(result))
    }
}

pub async fn handle(app: &App, req: &Value) -> Result<Value> {
    ensure!(
        req["confirmed"] == true && matches!(req["kind"].as_str(), Some("icon" | "page")),
        "请先确认访问范围"
    );
    let mut result = match timeout(Duration::from_secs(10), run(app, req)).await {
        Ok(Ok(Some(mut data))) => {
            data["status"] = json!("ok");
            data
        }
        Ok(Ok(None)) => json!({"status":"skipped"}),
        _ => json!({"status":"failed"}),
    };
    result["ok"] = json!(true);
    result["navigationRevision"] = json!(revision(&*app.db()?)?);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn page_policy_and_inert_html() {
        for raw in [
            "http://example.org",
            "https://example.org:443",
            "https://example.org/a?x",
            "https://user:pw@example.org",
            "https://[::1]",
            "https://localhost/",
            "https://0x7f000001/",
        ] {
            assert!(public_page(raw).is_none(), "{raw}");
        }
        let page = public_page("https://example.org/a/b#fragment").unwrap();
        assert_eq!(page.as_str(), "https://example.org/a/b");
        assert_eq!(
            page.join("/favicon.ico").unwrap().as_str(),
            "https://example.org/favicon.ico"
        );
        for raw in [
            "//elsewhere.org/a",
            "/i?token=x",
            "https://user@example.org",
            "data:image/png;base64,AA==",
        ] {
            assert!(same_origin(&page, raw).is_none());
        }
        let data = parse(
            br#"<script>"<meta name=description content=never>"</script>
           <meta content='A &amp; B' property=og:description>
           <META property='og:image' content='../cover.png'>"#,
        );
        assert_eq!(data.description.as_deref(), Some("A & B"));
        assert_eq!(
            same_origin(&page, &data.image.unwrap()).unwrap().as_str(),
            "https://example.org/cover.png"
        );
    }

    #[test]
    fn only_bounded_raster_inputs_become_static_images() -> Result<()> {
        let mut ico = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(24, 24).write_to(&mut ico, ImageFormat::Ico)?;
        let out = decode("image/x-icon", ico.get_ref(), true)?;
        assert_eq!(image::guess_format(&out)?, ImageFormat::Png);
        assert!(decode("image/png", ico.get_ref(), true).is_err());
        assert!(decode("image/x-icon", ico.get_ref(), false).is_err());
        assert!(decode("image/png", b"<svg/>", true).is_err());
        let mut huge = Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(4097, 1).write_to(&mut huge, ImageFormat::Png)?;
        assert!(decode("image/png", huge.get_ref(), true).is_err());
        Ok(())
    }

    #[tokio::test]
    async fn thousand_bookmarks_share_one_site_without_overriding_uploads() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let app = App::new(dir.path(), 0)?;
        let png = media::upload(
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            true,
        )?;
        {
            let mut db = app.db()?;
            let tx = db.transaction()?;
            for i in 0..1000 {
                tx.execute(
                    "INSERT INTO nodes VALUES(?,'work',NULL,'bookmark','',?,0,NULL)",
                    params![i.to_string(), format!("https://example.org/{i}")],
                )?;
            }
            let key = media::put(&tx, &png)?;
            tx.execute("INSERT INTO navigation_cards(node_id,space_id,url_hash,icon) VALUES('0','work',?,?)",params![hash("https://example.org/0"),key])?;
            attach(&tx, "example.org", Some(&png))?;
            assert_eq!(
                tx.query_row(
                    "SELECT count(*) FROM navigation_items WHERE auto_icon",
                    [],
                    |r| r.get::<_, usize>(0)
                )?,
                999
            );
            assert_eq!(
                tx.query_row("SELECT count(*) FROM navigation_cache", [], |r| r
                    .get::<_, usize>(0))?,
                1
            );
            attach(&tx, "example.org", None)?;
            assert_eq!(revision(&tx)?, 1);
            tx.commit()?;
        }
        super::super::web(
            &app,
            &json!({"action":"navigationClearCache","revision":0,"navigationRevision":1}),
        )
        .await?;
        assert_eq!(
            app.db()?.query_row(
                "SELECT count(*) FROM navigation_items WHERE icon IS NOT NULL",
                [],
                |r| r.get::<_, usize>(0)
            )?,
            1
        );
        Ok(())
    }
}
