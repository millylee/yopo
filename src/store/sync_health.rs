//! Read-only provider checkpoints for the extension. Never pass a Web settings
//! object, a provider response, an endpoint or an error string to Native Messaging.
use crate::model::{Node, PUBLIC, Snapshot, Tree, check_id};
use anyhow::{Context, Result, ensure};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn stamp(title: &str, url: &str) -> Result<String> {
    let canonical = url::Url::parse(url).ok();
    let text = canonical.as_ref().map(|u| u.as_str()).unwrap_or(url);
    Ok(hex::encode(Sha256::digest(serde_json::to_vec(&(
        title, text,
    ))?)))
}

fn bookmark(n: &Node) -> bool {
    n.deleted_at.is_none() && n.kind == "bookmark"
}

// A renamed or moved folder changes the path of its descendant bookmarks.
// Empty folders and numeric sort-key rebalancing are not bookmark differences.
fn modified<'a>(mut n: &'a Node, local: &'a Tree, remote: &Tree) -> bool {
    for _ in 0..=128 {
        let Some(r) = remote.get(&n.id) else {
            return true;
        };
        if n.title != r.title || n.url != r.url || n.parent_id != r.parent_id {
            return true;
        }
        let Some(parent) = n.parent_id.as_ref().and_then(|id| local.get(id)) else {
            return false;
        };
        n = parent;
    }
    true
}

fn checkpoint(db: &Connection, id: &str, local: &Tree) -> Result<Value> {
    let (kind, raw, at): (String, Option<String>, Option<i64>) = db.query_row(
        "SELECT c.kind,s.base,c.last_sync FROM effective_sync c JOIN sync s USING(space_id) WHERE c.space_id=?",
        [id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    if kind == "local" {
        return Ok(json!({"kind":"local"}));
    }
    ensure!(kind == "webdav" || kind == "s3", "未知存储类型");
    let (Some(raw), Some(at)) = (raw, at) else {
        return Ok(json!({"kind":kind}));
    };
    let remote: Snapshot = serde_json::from_str(&raw)?;
    remote.check(id)?;
    Ok(compare_remote(id, local, &remote, &kind, at))
}

pub(crate) fn compare_remote(
    id: &str,
    local: &Tree,
    remote: &Snapshot,
    kind: &str,
    at: i64,
) -> Value {
    let count = remote.nodes.values().filter(|n| bookmark(n)).count();
    let mut shared = 0;
    let mut changed = 0;
    let mut total = 0;
    for n in local.values().filter(|n| n.space_id == id && bookmark(n)) {
        total += 1;
        if remote.nodes.get(&n.id).is_some_and(bookmark) {
            shared += 1;
            changed += usize::from(modified(n, local, &remote.nodes));
        }
    }
    json!({"kind":kind,"at":at,"count":count,"localOnly":total-shared,"remoteOnly":count-shared,"changed":changed})
}

// Always called while holding the daemon's DB lock. Only IDs, types and
// digests leave the process. Never contact a provider or return its raw base.
pub fn sync_audit(db: &Connection, req: &Value) -> Result<Value> {
    let id = req["spaceId"].as_str().context("缺少空间")?;
    check_id(id)?;
    let revision = super::revision(db)?;
    let offset = req["offset"].as_u64().context("缺少分页位置")?;
    ensure!(
        offset <= 50000
            && ((offset == 0 && req.get("revision").is_none())
                || req["revision"].as_i64() == Some(revision)),
        "核对期间数据已变化"
    );
    ensure!(
        id != PUBLIC
            && db
                .prepare("SELECT 1 FROM spaces WHERE id=?")?
                .exists([id])?,
        "未知空间"
    );
    let public = !super::public_conflict(db)?;
    let mut stmt = db.prepare(
        "SELECT id,space_id,parent_id,kind,title,url FROM nodes
      WHERE deleted_at IS NULL AND (space_id=?1 OR (?2 AND space_id='public'))
      ORDER BY space_id,parent_id,sort,id LIMIT 1301 OFFSET ?3",
    )?;
    let mut rows = stmt.query(rusqlite::params![id, public, offset])?;
    let mut entries = Vec::new();
    let mut next = None;
    while let Some(row) = rows.next()? {
        if entries.len() == 1300 {
            next = Some(offset + 1300);
            break;
        }
        let digest = stamp(row.get_ref(4)?.as_str()?, row.get_ref(5)?.as_str()?)?;
        entries.push(json!([
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, String>(3)?,
            digest
        ]));
    }
    let mut result =
        json!({"ok":true,"revision":revision,"entries":entries,"nextOffset":next,"public":public});
    if next.is_none() {
        let local = super::Library::load(db)?;
        for (field, space) in [("activeBase", id), ("publicBase", PUBLIC)] {
            if space == PUBLIC && !public {
                continue;
            }
            result[field] =
                checkpoint(db, space, &local.nodes).unwrap_or(json!({"kind":"unknown"}));
        }
    }
    Ok(result)
}

pub fn sync_health(db: &Connection) -> Result<Value> {
    let paused: bool = db.query_row(
        "SELECT sync_paused FROM app_preferences WHERE id=1",
        [],
        |r| r.get(0),
    )?;
    let rows = db
        .prepare(
            "SELECT c.space_id,c.kind,c.last_sync,c.dirty,c.conflict_tag IS NOT NULL,
                    coalesce(nullif(c.error,''),nullif(d.error,'')) IS NOT NULL
             FROM effective_sync c LEFT JOIN default_sync d ON c.mode='inherit'
             ORDER BY c.space_id",
        )?
        .query_map([], |r| {
            let kind: String = r.get(1)?;
            let last: Option<i64> = r.get(2)?;
            let status = match kind.as_str() {
                "local" => "local",
                "webdav" | "s3" if r.get::<_, bool>(4)? => "conflict",
                "webdav" | "s3" if r.get::<_, bool>(5)? => "error",
                "webdav" | "s3" if paused => "paused",
                "webdav" | "s3" if last.is_none() || r.get::<_, bool>(3)? => "pending",
                "webdav" | "s3" => "synced",
                _ => return Ok(Value::Null),
            };
            Ok(json!({"spaceId":r.get::<_,String>(0)?,"kind":kind,
                      "status":status,"lastSync":last}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Value::Array(
        rows.into_iter().filter(|r| !r.is_null()).collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audit_counts_only_live_bookmarks_and_does_not_leak_raw_state() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = crate::store::open(dir.path())?;
        db.execute_batch(
            "INSERT INTO nodes VALUES
                ('folder','work',NULL,'folder','PRIVATE directory','',1,NULL),
                ('one','work','folder','bookmark','PRIVATE bookmark','https://private.invalid',1,NULL),
                ('shared','public',NULL,'bookmark','PRIVATE','https://private.invalid',1,NULL),
                ('unrelated','home',NULL,'bookmark','PRIVATE','https://private.invalid',1,NULL),
                ('two','work',NULL,'bookmark','PRIVATE','https://private.invalid',2,NULL);
             UPDATE sync SET kind='s3',endpoint='PRIVATE',username='PRIVATE' WHERE space_id='work';",
        )?;
        let query = json!({"spaceId":"work","offset":0});
        let initial = sync_audit(&db, &query)?;
        assert_eq!(initial["activeBase"], json!({"kind":"s3"}));
        assert_eq!(initial["publicBase"], json!({"kind":"local"}));
        let lib = crate::store::Library::load(&db)?;
        db.execute(
            "UPDATE sync SET base=?,last_sync=1234 WHERE space_id='work'",
            [serde_json::to_string(&lib.snapshot("work")?)?],
        )?;
        db.execute_batch(
            "UPDATE nodes SET title='PRIVATE renamed' WHERE id='folder';
             UPDATE nodes SET deleted_at=1235 WHERE id='two';
             INSERT INTO nodes VALUES ('new','work',NULL,'bookmark','PRIVATE','https://private.invalid',3,NULL);",
        )?;
        let value = sync_audit(&db, &query)?;
        assert_eq!(value["entries"].as_array().unwrap().len(), 4);
        assert_eq!(
            value["activeBase"],
            json!({"kind":"s3","at":1234,"count":2,"localOnly":1,"remoteOnly":1,"changed":1})
        );
        let text = value.to_string().to_lowercase();
        assert!(!text.contains("private") && !text.contains("unrelated"));
        assert_eq!(crate::store::revision(&db)?, 0);
        assert_eq!(
            stamp("Title", "https://example.org")?,
            stamp("Title", "https://example.org/")?
        );
        Ok(())
    }

    #[test]
    fn audit_pages_are_bounded_and_do_not_cross_revisions() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = crate::store::open(dir.path())?;
        db.execute_batch(
            "WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<1301)
             INSERT INTO nodes SELECT printf('%0128d',i),'work',NULL,'bookmark','Test','https://a.invalid/',i,NULL FROM ids;",
        )?;
        let first = sync_audit(&db, &json!({"spaceId":"work","offset":0}))?;
        assert_eq!(first["nextOffset"], 1300);
        assert!(first.get("activeBase").is_none());
        assert!(first.to_string().len() < 850_000);
        let mut query = json!({"spaceId":"work","offset":1300,"revision":0});
        let last = sync_audit(&db, &query)?;
        assert_eq!(last["entries"].as_array().unwrap().len(), 1);
        assert!(last["nextOffset"].is_null());
        query["revision"] = json!(1);
        assert!(sync_audit(&db, &query).is_err());
        assert!(sync_audit(&db, &json!({"spaceId":"work","offset":1300})).is_err());
        Ok(())
    }

    #[test]
    fn summaries_are_scoped_and_do_not_disclose_configuration() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db = crate::store::open(dir.path())?;
        crate::preferences::init(&db)?;
        db.execute_batch(
            "INSERT INTO default_sync VALUES
                 (1,'webdav','PRIVATE','PRIVATE','PRIVATE','PRIVATE',X'AB',123,'PRIVATE');
             UPDATE sync SET kind='local' WHERE space_id='home';
             UPDATE sync SET kind='s3',dirty=0,last_sync=123 WHERE space_id='public';",
        )?;
        let health = sync_health(&db)?;
        assert_eq!(health[0]["status"], "local");
        assert_eq!(health[1]["kind"], "s3");
        assert_eq!(health[1]["status"], "synced");
        assert_eq!(health[2]["kind"], "webdav");
        assert_eq!(health[2]["status"], "error");
        assert!(!health.to_string().contains("PRIVATE"));
        db.execute("UPDATE default_sync SET error=NULL", [])?;
        assert_eq!(sync_health(&db)?[2]["status"], "pending");
        db.execute("UPDATE app_preferences SET sync_paused=1", [])?;
        assert_eq!(sync_health(&db)?[1]["status"], "paused");
        db.execute(
            "UPDATE sync SET conflict_tag='PRIVATE' WHERE space_id='work'",
            [],
        )?;
        let health = sync_health(&db)?;
        assert_eq!(health[2]["status"], "conflict");
        assert!(!health.to_string().contains("PRIVATE"));
        Ok(())
    }
}
