//! Optional one-shot GET after a local comparison. Deliberately independent
//! of sync::handle: no probe, conflict resolution, acknowledgement or upload.
use super::{Bundle, settings};
use crate::{App, model::PUBLIC, remote, store};
use anyhow::{Context, Result, ensure};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::time::{Duration, Instant};

const EXPIRED: &str = "请重新核对本机书签。";
const TTL: Duration = Duration::from_secs(300);
const COOLDOWN: Duration = Duration::from_secs(15);

#[derive(PartialEq)]
struct Destination {
    space: String,
    kind: String,
    inherited: bool,
    fingerprint: [u8; 32],
}

struct Ticket {
    token: String,
    issued: Instant,
    active: String,
    revision: i64,
    destinations: Vec<Destination>,
}

#[derive(Default)]
pub(crate) struct Gate {
    tickets: VecDeque<Ticket>,
    last: Option<Instant>,
}

// Configuration can change independently of the bookmark revision. Retain
// only a digest of the destination and encrypted credential in memory.
fn destinations(db: &Connection, active: &str) -> Result<Vec<Destination>> {
    let public = !store::public_conflict(db)?;
    let mut stmt = db.prepare(
        "SELECT c.space_id,c.kind,c.mode,c.endpoint,c.username,c.bucket,c.region,coalesce(d.secret,s.secret)
         FROM effective_sync c JOIN sync s USING(space_id)
         LEFT JOIN default_sync d ON c.mode='inherit'
         WHERE (c.space_id=?1 OR (?2 AND c.space_id='public')) AND c.kind IN ('webdav','s3')
         ORDER BY c.space_id",
    )?;
    let mut rows = stmt.query(rusqlite::params![active, public])?;
    let mut items = vec![];
    while let Some(row) = rows.next()? {
        let mut hash = Sha256::new();
        for column in 3..=6 {
            let bytes = row.get_ref(column)?.as_str()?.as_bytes();
            hash.update((bytes.len() as u64).to_le_bytes());
            hash.update(bytes);
        }
        hash.update(row.get_ref(7)?.as_blob()?);
        items.push(Destination {
            space: row.get(0)?,
            kind: row.get(1)?,
            inherited: row.get_ref(2)?.as_str()? == "inherit",
            fingerprint: hash.finalize().into(),
        });
    }
    Ok(items)
}

pub(crate) fn preview(app: &App, req: &Value) -> Result<Value> {
    let paused = app.cloud_paused()?;
    let db = app.db()?;
    let mut result = store::sync_audit(&db, req)?;
    if !result["nextOffset"].is_null() {
        return Ok(result);
    }
    result["cloudPaused"] = json!(paused);
    let active = req["spaceId"].as_str().context(EXPIRED)?;
    if !paused
        && let Ok(targets) = destinations(&db, active)
        && !targets.is_empty()
        && let Ok(mut gate) = app.audit_gate.lock()
    {
        if gate.tickets.len() >= 8 {
            gate.tickets.pop_front();
        }
        let token = store::uuid();
        result["auditTicket"] = json!(token);
        gate.tickets.push_back(Ticket {
            token,
            issued: Instant::now(),
            active: active.to_string(),
            revision: result["revision"].as_i64().context(EXPIRED)?,
            destinations: targets,
        });
    }
    Ok(result)
}

impl Ticket {
    fn check(&self, db: &Connection) -> Result<()> {
        ensure!(
            self.issued.elapsed() < TTL
                && self.revision == store::revision(db)?
                && destinations(db, &self.active)? == self.destinations,
            EXPIRED
        );
        Ok(())
    }
}

async fn read(app: &App, target: Option<&str>) -> Result<Bundle> {
    let (cfg, _) = settings::load(&*app.db()?, target)?;
    let key = target.unwrap_or(settings::LIBRARY_KEY);
    let (_, body) = tokio::time::timeout(Duration::from_secs(9), remote::get(&cfg, key))
        .await??
        .context("没有远端文件")?;
    Bundle::read(&body, target)
}

pub(crate) async fn live(app: &App, req: &Value) -> Result<Value> {
    let token = req["ticket"].as_str().context(EXPIRED)?;
    ensure!(
        token.len() == 36
            && *req == json!({"action":"syncAuditLive","ticket":token,"confirmed":true}),
        EXPIRED
    );
    // Serializes against configuration changes and transfers. Never hold
    // the SQLite connection or the ticket lock during network I/O.
    let Ok(_guard) = app.sync_lock.try_lock() else {
        return Ok(json!({"ok":false,"reason":"busy"}));
    };
    if app.cloud_paused()? {
        return Ok(json!({"ok":false,"reason":"paused"}));
    }
    let ticket = {
        let mut gate = app
            .audit_gate
            .lock()
            .map_err(|_| anyhow::anyhow!(EXPIRED))?;
        let index = gate
            .tickets
            .iter()
            .position(|t| t.token == token)
            .context(EXPIRED)?;
        if gate.last.is_some_and(|last| last.elapsed() < COOLDOWN) {
            return Ok(json!({"ok":false,"reason":"cooldown"}));
        }
        gate.tickets.remove(index).context(EXPIRED)?
    };
    let local = {
        let db = app.db()?;
        ticket.check(&db)?;
        store::Library::load(&db)?
    };
    app.audit_gate
        .lock()
        .map_err(|_| anyhow::anyhow!(EXPIRED))?
        .last = Some(Instant::now());
    let mut result = json!({"ok":true,"revision":ticket.revision});
    let mut fetched_bundle = false;
    for destination in &ticket.destinations {
        if destination.inherited && fetched_bundle {
            continue;
        }
        fetched_bundle |= destination.inherited;
        let target = (!destination.inherited).then_some(destination.space.as_str());
        if app.cloud_paused()? {
            return Ok(json!({"ok":false,"reason":"paused"}));
        }
        ticket.check(&*app.db()?)?;
        let Ok(bundle) = read(app, target).await else {
            continue;
        };
        let at = store::now();
        for item in &ticket.destinations {
            if item.inherited != destination.inherited || target.is_some_and(|id| id != item.space)
            {
                continue;
            }
            if let Some(snapshot) = bundle.spaces.get(&item.space) {
                let field = if item.space == PUBLIC {
                    "publicLive"
                } else {
                    "activeLive"
                };
                result[field] =
                    store::compare_remote(&item.space, &local.nodes, snapshot, &item.kind, at);
            }
        }
    }
    ticket.check(&*app.db()?)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    use crate::model::PUBLIC_NAME;

    fn local_check(app: &App) -> Result<Value> {
        preview(
            app,
            &json!({"action":"syncAudit","offset":0,"spaceId":"work"}),
        )
    }

    fn request(preview: &Value) -> Value {
        json!({"action":"syncAuditLive","ticket":preview["auditTicket"],"confirmed":true})
    }

    #[tokio::test]
    async fn confirmation_scope_and_expiry_are_checked_before_network_io() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let app = App::new(dir.path(), 0)?;
        assert!(local_check(&app)?.get("auditTicket").is_none());
        app.db()?.execute(
            "UPDATE sync SET kind='webdav',endpoint='PRIVATE' WHERE space_id='work'",
            [],
        )?;
        let consent = request(&local_check(&app)?);
        let mut extra = consent.clone();
        extra["endpoint"] = json!("PRIVATE");
        assert!(live(&app, &extra).await.is_err());
        extra = consent.clone();
        extra["confirmed"] = json!(false);
        assert!(live(&app, &extra).await.is_err());
        app.db()?
            .execute("UPDATE app_preferences SET sync_paused=1", [])?;
        assert!(local_check(&app)?.get("auditTicket").is_none());
        assert_eq!(live(&app, &consent).await?["reason"], "paused");
        app.db()?
            .execute("UPDATE app_preferences SET sync_paused=0", [])?;
        app.db()?.execute(
            "UPDATE sync SET username='new user' WHERE space_id='work'",
            [],
        )?;
        assert!(live(&app, &consent).await.is_err());
        let stale = request(&local_check(&app)?);
        store::log(&*app.db()?, "test-revision", "test", &json!({}))?;
        assert!(live(&app, &stale).await.is_err());
        let expired = request(&local_check(&app)?);
        app.audit_gate
            .lock()
            .unwrap()
            .tickets
            .back_mut()
            .unwrap()
            .issued -= TTL;
        assert!(live(&app, &expired).await.is_err());
        let old = request(&local_check(&app)?);
        for _ in 0..9 {
            local_check(&app)?;
        }
        assert_eq!(app.audit_gate.lock().unwrap().tickets.len(), 8);
        assert!(live(&app, &old).await.is_err());
        Ok(())
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn get_only_for_webdav_and_s3_with_distinct_live_and_cached_local_counts() -> Result<()> {
        use bytes::Bytes;
        use http_body_util::{BodyExt, Full};
        use hyper::{Request, Response, body::Incoming, server::conn::http1, service::service_fn};
        use hyper_util::rt::TokioIo;
        use std::sync::{Arc, Mutex};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let endpoint = format!("http://{}", listener.local_addr()?);
        let seen = Arc::new(Mutex::new(Vec::new()));
        let calls = seen.clone();
        let work = json!({"schema":1,"space":{"id":"work","name":"work"},"nodes":{
            "added":{"id":"added","parentId":null,"spaceId":"work","type":"bookmark",
                     "title":"REMOTE_PRIVATE","url":"https://example.invalid","sort":1,"deletedAt":null}
        }});
        let bundle = json!({"schema":2,"spaces":{"work":work,"public":{
            "schema":1,"builtin":true,"space":{"id":"public","name":PUBLIC_NAME},"nodes":{}
        }}});
        let server = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let calls = calls.clone();
                let bundle = bundle.clone();
                let service = service_fn(move |req: Request<Incoming>| {
                    let calls = calls.clone();
                    let bundle = bundle.clone();
                    async move {
                        let (parts, body) = req.into_parts();
                        let bytes = body.collect().await.unwrap().to_bytes();
                        let path = parts.uri.to_string();
                        calls.lock().unwrap().push((
                            parts.method.clone(),
                            path.clone(),
                            bytes.len(),
                        ));
                        let response = if path.ends_with("/work.json") {
                            &bundle["spaces"]["work"]
                        } else {
                            &bundle
                        };
                        let body = Full::new(Bytes::from(response.to_string()));
                        let code = if path.starts_with("/missing/") {
                            404
                        } else {
                            200
                        };
                        Ok::<_, std::convert::Infallible>(
                            Response::builder()
                                .status(code)
                                .header("etag", "\"v2\"")
                                .body(body)
                                .unwrap(),
                        )
                    }
                });
                tokio::spawn(async move {
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(stream), service)
                        .await;
                });
            }
        });
        for (kind, independent, missing) in [
            ("webdav", false, false),
            ("s3", false, false),
            ("s3", true, false),
            ("webdav", false, true),
        ] {
            let dir = tempfile::tempdir()?;
            let app = App::new(dir.path(), 0)?;
            let url = if missing {
                format!("{endpoint}/missing/")
            } else {
                endpoint.clone()
            };
            let cfg = json!({"kind":kind,"endpoint":url,"username":"test","password":"fake","bucket":"test-bucket"});
            let before = {
                let mut db = app.db()?;
                if independent {
                    settings::configure(&mut db, Some("work"), &cfg)?;
                } else {
                    settings::configure(&mut db, None, &cfg)?;
                }
                let snap = store::Library::load(&db)?.snapshot("work")?;
                db.execute(
                    "UPDATE sync SET base=?,last_sync=1234,dirty=0 WHERE space_id='work'",
                    [serde_json::to_string(&snap)?],
                )?;
                db.total_changes()
            };
            let preview = local_check(&app)?;
            assert_eq!(preview["activeBase"]["count"], 0);
            assert!(seen.lock().unwrap().is_empty());
            let consent = request(&preview);
            let result = live(&app, &consent).await?;
            assert!(!result.to_string().contains("PRIVATE"));
            if missing {
                assert!(result.get("activeLive").is_none());
            } else {
                assert_eq!(result["activeLive"]["count"], 1);
                assert_eq!(result["activeLive"]["remoteOnly"], 1);
                assert_eq!(result["activeLive"]["localOnly"], 0);
                assert!(result["activeLive"]["at"].as_i64().unwrap() > 1234);
                assert_eq!(result.get("publicLive").is_some(), !independent);
            }
            assert!(live(&app, &consent).await.is_err());
            let second = local_check(&app)?;
            assert_eq!(second["activeBase"], preview["activeBase"]);
            assert_eq!(live(&app, &request(&second)).await?["reason"], "cooldown");
            assert_eq!(app.db()?.total_changes(), before);
            let path = match (kind, independent, missing) {
                ("s3", true, _) => "/test-bucket/yopo/v1/work.json",
                ("s3", false, _) => "/test-bucket/yopo/v1/yopo.library.json",
                (_, _, true) => "/missing/yopo-library.json",
                _ => "/yopo-library.json",
            };
            assert_eq!(
                std::mem::take(&mut *seen.lock().unwrap()),
                vec![(hyper::Method::GET, path.to_owned(), 0)]
            );
        }
        server.abort();
        Ok(())
    }
}
