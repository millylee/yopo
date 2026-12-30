use crate::{App, native, store, sync};
use anyhow::{Context, Result, bail, ensure};
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Request, Response, StatusCode, body::Incoming, server::conn::http1, service::service_fn,
};
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::net::TcpListener;

type Resp = Response<Full<Bytes>>;
pub const MAX: usize = 32 * 1024 * 1024;
fn reply(code: StatusCode, ty: &str, body: impl Into<Bytes>) -> Resp {
    Response::builder().status(code)
    .header("Content-Type",ty)
    .header("Cache-Control","no-store")
    .header("X-Content-Type-Options","nosniff")
    .header("Referrer-Policy","no-referrer")
    .header("Content-Security-Policy","default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    .body(Full::new(body.into())).unwrap()
}
fn answer(code: StatusCode, v: Value) -> Resp {
    reply(code, "application/json; charset=utf-8", v.to_string())
}

async fn route(req: Request<Incoming>, app: Arc<App>) -> Result<Resp> {
    let h = req.headers();
    let expected = format!("127.0.0.1:{}", app.session.port);
    ensure!(
        h.get("host").is_some_and(|v| v == expected.as_str()),
        "仅支持本地地址"
    );
    ensure!(
        h.get("origin")
            .is_none_or(|v| v == app.session.url().as_str()),
        "不允许跨来源访问"
    );
    let path = req.uri().path();
    let ipc = path == "/native";
    if req.method() == "GET" && path != "/api/state" {
        let (ty, body) = match path {
            "/" => (
                "text/html; charset=utf-8",
                include_str!("../apps/web/index.html"),
            ),
            "/app.js" => (
                "text/javascript; charset=utf-8",
                include_str!("../apps/web/app.js"),
            ),
            "/styles.css" => (
                "text/css; charset=utf-8",
                include_str!("../apps/web/styles.css"),
            ),
            "/brand/yopo-round-light.svg" => (
                "image/svg+xml",
                include_str!("../assets/brand/yopo-round-light.svg"),
            ),
            "/brand/yopo-round-dark.svg" => (
                "image/svg+xml",
                include_str!("../assets/brand/yopo-round-dark.svg"),
            ),
            "/brand/yopo-pip.svg" => (
                "image/svg+xml",
                include_str!("../assets/brand/yopo-pip.svg"),
            ),
            _ => return Ok(reply(StatusCode::NOT_FOUND, "text/plain", "not found")),
        };
        return Ok(reply(StatusCode::OK, ty, body));
    }
    let allowed = if ipc {
        h.get("x-yopo-host")
            .is_some_and(|v| v == app.session.key.as_str())
    } else {
        h.get("x-yopo").is_some_and(|v| v == "1")
    };
    if !allowed {
        return Ok(answer(
            StatusCode::FORBIDDEN,
            json!({"ok":false,"error":"拒绝未授权请求"}),
        ));
    }
    // 0.4 and 0.5 predate the protocol header. Explicitly incompatible
    // requests must fail before parsing or executing any write.
    if h.get("x-yopo-protocol")
        .is_some_and(|v| v != crate::PROTOCOL_VERSION.to_string().as_str())
    {
        return Ok(answer(
            StatusCode::CONFLICT,
            json!({"ok":false,
            "protocolVersion":crate::PROTOCOL_VERSION,"error":"本机协议不兼容，未写入。请升级 Yopo。"}),
        ));
    }
    let msg: Value = if req.method() == "GET" && path == "/api/state" {
        json!({"action":"state"})
    } else {
        ensure!(
            req.method() == "POST" && matches!(path, "/api/command" | "/native"),
            "未知接口"
        );
        ensure!(
            h.get("content-type")
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.split(';').next() == Some("application/json")),
            "仅接受 JSON"
        );
        let data = tokio::time::timeout(
            Duration::from_secs(15),
            Limited::new(req.into_body(), MAX).collect(),
        )
        .await?
        .map_err(|_| anyhow::anyhow!("请求体过大或不完整"))?
        .to_bytes();
        serde_json::from_slice(&data).context("无效的 JSON")?
    };
    let mut v = match msg["action"].as_str().unwrap_or_default() {
        "open" if ipc => json!({"ok":true}),
        "watch" if ipc => {
            // Subscribe before reading the revision so a commit cannot fall in between.
            let changed = app.changed.notified();
            let known = msg["revision"].as_i64().context("缺少同步版本")?;
            if store::revision(&*app.db()?)? == known {
                let _ = tokio::time::timeout(Duration::from_secs(20), changed).await;
            }
            json!({"ok":true,"revision":store::revision(&*app.db()?)?})
        }
        "stop" if ipc => {
            app.stop.notify_one();
            json!({"ok":true})
        }
        "backup" if ipc => {
            native::backup(&app.dir, &msg)?;
            json!({"ok":true})
        }
        "preferences" if !ipc => app.update_preferences(&msg)?,
        "checkDesktopUpdate" if !ipc => crate::updates::check(&msg).await?,
        "navigationSite" if !ipc => crate::navigation::site::handle(&app, &msg).await?,
        "navigationTransfer" if !ipc => crate::navigation::transfer::handle(&app, &msg).await?,
        "syncAudit" if ipc => sync::audit::preview(&app, &msg)?,
        "syncAuditLive" if ipc => sync::audit::live(&app, &msg).await?,
        "navigationOffline" if ipc => crate::navigation::extension::offline(&*app.db()?, &msg)?,
        "navigationCapture" if ipc => crate::navigation::extension::capture(&app, &msg).await?,
        "navigationMeta" | "navigationImages" | "navigationSave" | "navigationClearCache"
            if !ipc =>
        {
            crate::navigation::web(&app, &msg).await?
        }
        "checkLinks" if !ipc => crate::links::inspect(&app, &msg).await?,
        "previewRestore" if !ipc => store::command(&mut *app.db()?, &msg, false)?,
        "previewCleanup" | "cleanup" if !ipc => store::maintenance(&app, &msg)?,
        "configure" | "sync" | "configureDefault" | "syncDefault" | "prepareNutstore"
        | "previewConflict" | "previewRemoteCopy" | "removeRemoteCopy"
            if !ipc =>
        {
            let response = sync::handle(&app, &msg).await?;
            if msg["action"] == "configureDefault"
                || msg["action"] == "prepareNutstore"
                || msg["kind"] == "inherit"
            {
                app.sync_requested.notify_one();
            }
            response
        }
        "spacePrefs" if !ipc => {
            let result = store::command(&mut *app.db()?, &msg, false)?;
            app.changed.notify_waiters();
            result
        }
        "state" | "apply" | "restore" | "snapshot" | "space" => {
            let result = store::command(&mut *app.db()?, &msg, ipc)?;
            if msg["action"] != "state" {
                app.changed.notify_waiters();
            }
            result
        }
        _ => bail!("未知操作"),
    };
    if msg["action"] == "state" || msg["action"] == "open" {
        v["protocolVersion"] = json!(crate::PROTOCOL_VERSION);
        v["daemonVersion"] = json!(env!("CARGO_PKG_VERSION"));
        crate::annotate_build(&mut v);
    }
    if msg["action"] == "state" && !ipc {
        let (locale, paused) = app.preferences()?;
        v["locale"] = json!(locale.id());
        v["syncPaused"] = json!(paused);
        v["checkLinksVersion"] = json!(1);
        v["navigationTransferVersion"] = json!(1);
    }
    // Piggyback a bounded summary on the last state page and on already
    // scheduled watch replies. A diagnostic must never wake a provider, delay
    // a sync retry or turn a successfully read bookmark page into an error.
    if ipc
        && msg["includeSyncHealth"] == true
        && (msg["action"] == "watch" || (msg["action"] == "state" && v["nextOffset"].is_null()))
        && let Ok(db) = app.db()
        && store::revision(&db).ok() == v["revision"].as_i64()
        && let Ok(health) = store::sync_health(&db)
    {
        v["syncHealth"] = health;
    }
    if ipc {
        v["url"] = json!(app.session.url())
    }
    Ok(answer(StatusCode::OK, v))
}

pub async fn serve(listener: TcpListener, app: Arc<App>) -> Result<()> {
    #[cfg(unix)]
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    #[cfg(unix)]
    let terminated = terminate.recv();
    #[cfg(not(unix))]
    let terminated = std::future::pending::<()>();
    tokio::pin!(terminated);
    let bg = app.clone();
    let task = tokio::spawn(async move {
        let mut failures = std::collections::HashMap::new();
        loop {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(5)) => {},
                _ = bg.sync_requested.notified() => { failures.remove(&None); },
            }
            if let Err(e) = native::drain(&bg) {
                eprintln!("Inbox: {e}");
            }
            if let Err(e) = store::prune_due(&bg) {
                eprintln!("Cleanup: {e}");
            }
            if !matches!(bg.cloud_paused(), Ok(false)) {
                continue;
            }
            if let Ok(ids) = sync::due(&bg) {
                for id in ids {
                    if failures.get(&id).is_some_and(|until| *until > store::now()) {
                        continue;
                    }
                    let request = match &id {
                        Some(space) => json!({"action":"sync","spaceId":space}),
                        None => json!({"action":"syncDefault"}),
                    };
                    if sync::handle(&bg, &request).await.is_err() {
                        failures.insert(id, store::now() + 180_000);
                    } else {
                        failures.remove(&id);
                    }
                }
            }
        }
    });
    let permits = Arc::new(tokio::sync::Semaphore::new(48));
    loop {
        tokio::select! {
            _=app.stop.notified()=>break,
            _=tokio::signal::ctrl_c()=>break,
            _=&mut terminated=>break,
            stream=listener.accept()=>{
                let (socket,_)=stream?;
                let Ok(permit)=permits.clone().try_acquire_owned() else {continue};
                let api=app.clone();
                tokio::spawn(async move{
                    let _permit=permit;
                    let service=service_fn(move|req|{
                        let api=api.clone();
                        async move{
                            Ok::<_,std::convert::Infallible>(route(req,api).await.unwrap_or_else(|e|answer(StatusCode::BAD_REQUEST,json!({"ok":false,"error":e.to_string()}))))
                        }
                    });
                    let _=tokio::time::timeout(Duration::from_secs(120),http1::Builder::new().keep_alive(false).serve_connection(TokioIo::new(socket),service)).await;
                });
            }
        }
    }
    task.abort();
    tokio::time::sleep(Duration::from_millis(80)).await;
    Ok(())
}
