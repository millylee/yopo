//! Read-only provider checkpoints for the extension. Never pass a Web settings
//! object, a provider response, an endpoint or an error string to Native Messaging.
use anyhow::Result;
use rusqlite::Connection;
use serde_json::{Value, json};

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
