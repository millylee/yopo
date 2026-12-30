//! Read-only, user-initiated search for a lost single-local Chromium binding.
//! Never return a checkpoint, URL, bookmark title, path or private subtree.
//! Only the extension can compare the digests against its own live tree.
use crate::{model::Node, server::MAX};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::Path,
    time::{Duration, Instant},
};

const UNAVAILABLE: &str = "没有可核对的本机切换备份，请使用原配置的完整备份。";
const TOO_LARGE: &str = "备份查找超过限制，请使用完整备份。";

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

fn id(v: &Value) -> Result<&str> {
    let s = v.as_str().context(UNAVAILABLE)?;
    crate::model::check_id(s).map_err(|_| anyhow::anyhow!(UNAVAILABLE))?;
    Ok(s)
}

fn list(v: &Value, max: usize) -> Result<&[Value]> {
    let values = v.as_array().context(UNAVAILABLE)?;
    ensure!(values.len() <= max, TOO_LARGE);
    Ok(values)
}

// Field order, nulls and binary64 are shared with bindingLookup.ts. Arrays
// avoid relying on JSON object key iteration or decimal formatting rules.
fn summary(msg: &Value, at: i64) -> Result<Value> {
    let saved = &msg["backup"];
    let b = &saved["binding"];
    let client = id(&b["clientId"])?;
    ensure!(
        msg["action"] == "backup"
            && msg["reason"] == "switch"
            && msg["clientId"] == client
            && b["scope"] == "local"
            && b["peer"].is_null()
            && (b["accountOffline"].is_null() || b["accountOffline"] == false),
        UNAVAILABLE
    );
    let fixed = list(&b["fixed"], 50_000)?
        .iter()
        .map(id)
        .collect::<Result<Vec<_>>>()?;
    let spaces = list(&b["spaces"], 256)?
        .iter()
        .map(|s| Ok([id(&s["id"])?, id(&s["folder"])?]))
        .collect::<Result<Vec<_>>>()?;
    let mut links = Vec::new();
    let mut records = Vec::new();
    for link in list(&b["links"], 50_000)? {
        let native = id(&link["native"])?;
        let row: Node = serde_json::from_value(link["node"].clone())
            .map_err(|_| anyhow::anyhow!(UNAVAILABLE))?;
        ensure!(row.deleted_at.is_none(), UNAVAILABLE);
        links.push([native, id(&link["node"]["id"])?]);
        records.push(json!([
            native,
            row.id,
            row.space_id,
            row.parent_id,
            row.kind,
            row.title,
            row.url,
            hex::encode(row.sort.to_be_bytes())
        ]));
    }
    ensure!(!links.is_empty(), UNAVAILABLE);
    let mut board = Vec::new();
    let mut stack: Vec<_> = list(&saved["before"], 258)?.iter().rev().collect();
    while let Some(n) = stack.pop() {
        ensure!(board.len() < 100_000, TOO_LARGE);
        let children = if n["children"].is_null() {
            None
        } else {
            Some(list(&n["children"], 100_000)?)
        };
        board.push(json!([
            id(&n["id"])?,
            n["title"],
            n["url"],
            children.map(|v| v.len())
        ]));
        if let Some(c) = children {
            stack.extend(c.iter().rev());
        }
    }
    let digest = |values: Vec<Value>| -> Result<String> {
        Ok(hex::encode(Sha256::digest(serde_json::to_vec(&values)?)))
    };
    let result = json!({"ok": true, "at": at, "clientId": client, "active": id(&b["active"])?,
        "archive":id(&b["archive"])?, "fixed": fixed, "spaces": spaces, "links": links,
        "beforeDigest": digest(board)?, "recordsDigest":digest(records)?});
    ensure!(serde_json::to_vec(&result)?.len() <= 900 * 1024, TOO_LARGE);
    Ok(result)
}

pub(super) fn find(base: &Path, req: &Value) -> Result<Value> {
    let start = Instant::now();
    let bar = id(&req["bar"])?;
    let other = id(&req["other"])?;
    let store = id(&req["store"])?;
    let folders = list(&req["folders"], 257)?
        .iter()
        .map(id)
        .collect::<Result<HashSet<_>>>()?;
    ensure!(folders.len() >= 2, UNAVAILABLE);
    let dir = base.join("native-backups");
    let meta = dir.symlink_metadata().ok().context(UNAVAILABLE)?;
    ensure!(meta.is_dir() && ordinary(&meta), UNAVAILABLE);
    let mut candidates = Vec::new();
    for (count, entry) in fs::read_dir(&dir)?.enumerate() {
        ensure!(
            count < 8192 && start.elapsed() < Duration::from_secs(4),
            TOO_LARGE
        );
        let name = entry?.file_name();
        let Some((at, key)) = name
            .to_str()
            .and_then(|s| s.strip_suffix(".json"))
            .and_then(|s| s.split_once("-switch-"))
        else {
            continue;
        };
        let Ok(at) = at.parse::<i64>() else { continue };
        if at > 0 && uuid::Uuid::parse_str(key).is_ok_and(|v| v.to_string() == key) {
            candidates.push((at, key.to_string(), dir.join(&name)));
        }
    }
    candidates.sort_unstable_by(|a, b| b.cmp(a));
    let mut budget = 64 * 1024 * 1024;
    for (at, key, path) in candidates.into_iter().take(64) {
        ensure!(start.elapsed() < Duration::from_secs(4), TOO_LARGE);
        let Ok(meta) = path.symlink_metadata() else {
            continue;
        };
        if !ordinary(&meta) || !meta.is_file() || meta.len() > MAX as u64 {
            continue;
        }
        ensure!(meta.len() <= budget, TOO_LARGE);
        let mut data = Vec::new();
        fs::File::open(path)?
            .take(meta.len() + 1)
            .read_to_end(&mut data)?;
        ensure!(data.len() as u64 == meta.len(), UNAVAILABLE);
        budget -= meta.len();
        let Ok(msg) = serde_json::from_slice::<Value>(&data) else {
            continue;
        };
        let b = &msg["backup"]["binding"];
        if b["bar"] != bar || b["other"] != other || b["store"] != store {
            continue;
        }
        // Do not fall through to an older snapshot if the latest matching
        // profile changed scope, contains a different layout, or has pending edits.
        ensure!(msg["id"] == key, UNAVAILABLE);
        let mut expected = HashSet::from([id(&b["archive"])?]);
        for s in list(&b["spaces"], 256)? {
            expected.insert(id(&s["folder"])?);
        }
        ensure!(expected == folders, UNAVAILABLE);
        let inbox = base.join("inbox.db");
        if inbox.try_exists()? {
            let db = Connection::open_with_flags(inbox, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            db.busy_timeout(Duration::from_millis(200))?;
            let pending: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM inbox WHERE client=?)",
                [id(&b["clientId"])?],
                |r| r.get(0),
            )?;
            ensure!(!pending, "原绑定仍有离线操作，请先完成本机同步。");
        }
        return summary(&msg, at);
    }
    anyhow::bail!(UNAVAILABLE)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn checkpoint(base: &Path, at: i64, scope: &str) -> Result<()> {
        let dir = base.join("native-backups");
        fs::create_dir_all(&dir)?;
        let key = crate::store::uuid();
        let msg = json!({
            "action":"backup","reason":"switch","id":key,"clientId":"profile",
            "backup":{
                "before":[{"id":"1","title":"Private bar","children":[
                    {"id":"55","title":"Secret","url":"https://private.invalid/path"}]}],
                "binding":{"clientId":"profile","bar":"1","other":"2","store":"3","scope":scope,
                    "active":"work","archive":"4","fixed":["55"],
                    "spaces":[{"id":"work","name":"Secret space","folder":"5"}],
                    "links":[{"native":"56","node":{"id":"row","spaceId":"work","parentId":null,
                        "type":"bookmark","title":"Private item","sort":512.0,"deletedAt":null,
                        "url":"https://site.invalid/path"}}]
                }
            }
        });
        fs::write(
            dir.join(format!("{at}-switch-{key}.json")),
            serde_json::to_vec(&msg)?,
        )?;
        Ok(())
    }

    fn request() -> Value {
        json!({"bar":"1","other":"2","store":"3","folders":["4","5"]})
    }

    #[test]
    fn only_return_ids_and_digests_from_the_latest_matching_local_backup() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path();
        assert!(find(path, &request()).is_err());
        checkpoint(path, 1, "local")?;
        checkpoint(path, 2, "local")?;
        let proof = find(path, &request())?;
        assert_eq!(proof["at"], 2);
        assert_eq!(proof["links"], json!([["56", "row"]]));
        assert_eq!(proof["beforeDigest"].as_str().unwrap().len(), 64);
        for token in ["private", "secret", "https://", ".invalid", "title", "url"] {
            assert!(!proof.to_string().to_lowercase().contains(token));
        }
        let mut bad = request();
        bad["store"] = json!("../other");
        assert!(find(path, &bad).is_err());
        bad["store"] = json!("42");
        assert!(find(path, &bad).is_err());
        bad = request();
        bad["folders"] = json!(["5", "4", "7"]);
        assert!(find(path, &bad).is_err());
        checkpoint(path, 3, "account")?;
        assert!(find(path, &request()).is_err());
        Ok(())
    }

    #[test]
    fn a_pending_operation_for_that_profile_blocks_recovery() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        checkpoint(tmp.path(), 10, "local")?;
        super::super::queue(tmp.path(), &json!({"id":"op","clientId":"profile"}))?;
        assert!(find(tmp.path(), &request()).is_err());
        Ok(())
    }
}
