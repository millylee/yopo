//! Host process: native messaging frames in, authenticated loopback commands out.
//! No logs on stdout. The separate inbox can accept operations without starting the daemon.
mod lookup;

use crate::{App, Session, model::check_id, server::MAX, store};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};

fn inbox(dir: &Path) -> Result<Connection> {
    let db = Connection::open(dir.join("inbox.db"))?;
    db.execute_batch(
        "PRAGMA synchronous=FULL;
         CREATE TABLE IF NOT EXISTS inbox(
            id TEXT PRIMARY KEY, client TEXT NOT NULL, body TEXT NOT NULL, error TEXT
         );",
    )?;
    Ok(db)
}
fn queue(dir: &Path, req: &Value) -> Result<Value> {
    let id = req["id"].as_str().context("操作 ID 缺失")?;
    let client = req["clientId"].as_str().context("客户端 ID 缺失")?;
    check_id(id)?;
    check_id(client)?;
    let db = inbox(dir)?;
    let body = req.to_string();
    db.execute(
        "INSERT OR IGNORE INTO inbox(id,client,body) VALUES(?,?,?)",
        params![id, client, body],
    )?;
    let recorded: String = db.query_row("SELECT body FROM inbox WHERE id=?", [id], |r| r.get(0))?;
    ensure!(body == recorded, "离线操作 ID 冲突");
    Ok(json!({"ok":true,"status":"queued"}))
}

pub fn drain(app: &App) -> Result<()> {
    let db = inbox(&app.dir)?;
    let mut blocked = std::collections::HashSet::new();
    let mut st = db.prepare("SELECT id,client,body FROM inbox ORDER BY rowid")?;
    let pending = st
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (id, client, body) in pending {
        if blocked.contains(&client) {
            continue;
        }
        let request = serde_json::from_str(&body)?;
        match store::command(&mut *app.db()?, &request, true) {
            Ok(_) => {
                db.execute("DELETE FROM inbox WHERE id=?", [id])?;
                app.changed.notify_waiters();
            }
            Err(e) => {
                blocked.insert(client);
                db.execute(
                    "UPDATE inbox SET error=? WHERE id=?",
                    params![e.to_string(), id],
                )?;
            }
        }
    }
    Ok(())
}

pub fn backup(dir: &Path, msg: &Value) -> Result<()> {
    let id = msg["id"].as_str().context("缺少备份 ID")?;
    check_id(id)?;
    let reason = msg["reason"].as_str().context("缺少备份类型")?;
    ensure!(
        matches!(reason, "switch" | "initial") && msg["backup"].is_object(),
        "无效备份"
    );
    let dir = dir.join("native-backups");
    fs::create_dir_all(&dir)?;
    let tmp = dir.join(format!("{}.tmp", store::uuid()));
    let mut file = fs::File::create_new(&tmp)?;
    file.write_all(&serde_json::to_vec(msg)?)?;
    file.sync_all()?;
    drop(file);
    fs::rename(
        tmp,
        dir.join(format!("{}-{reason}-{id}.json", store::now())),
    )?;
    Ok(())
}

pub async fn send(dir: &Path, req: &Value) -> Result<Value> {
    let session: Session = serde_json::from_slice(&fs::read(dir.join("session.json"))?)?;
    send_to(&session, req).await
}

pub fn spawn_daemon() -> Result<()> {
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.arg("serve")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
        // A detached daemon must not hold the browser's native messaging pipes open.
        for stream in [
            std::io::stdin().as_raw_handle(),
            std::io::stdout().as_raw_handle(),
            std::io::stderr().as_raw_handle(),
        ] {
            // SAFETY: the standard streams own their handles for the lifetime of the host.
            unsafe {
                SetHandleInformation(stream, HANDLE_FLAG_INHERIT, 0);
            }
        }
        // The browser may put the messaging host in a job object, so detach its child.
        cmd.creation_flags(0x08000000 | 0x01000000);
        if cmd.spawn().is_err() {
            cmd.creation_flags(0x08000000).spawn()?;
        }
    }
    #[cfg(unix)]
    crate::unix::spawn_daemon(&mut cmd)?;
    #[cfg(not(any(unix, windows)))]
    cmd.spawn()?;
    Ok(())
}

pub async fn send_to(session: &Session, req: &Value) -> Result<Value> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_millis(600))
        .timeout(Duration::from_secs(30))
        .build()?;
    let resp = client
        .post(format!("{}/native", session.url()))
        .header("X-Yopo-Host", &session.key)
        .header("X-Yopo-Protocol", crate::PROTOCOL_VERSION)
        .json(req)
        .send()
        .await?;
    Ok(resp.json().await?)
}

pub async fn wake(dir: &Path) -> Result<Value> {
    let msg = json!({"action":"open"});
    if let Ok(v) = send(dir, &msg).await
        && v["ok"] == true
    {
        return Ok(v);
    }
    spawn_daemon()?;
    for _ in 0..80 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if let Ok(v) = send(dir, &msg).await
            && v["ok"] == true
        {
            return Ok(v);
        }
    }
    bail!("本地服务启动超时，请手动运行 yopo serve")
}

async fn relay(dir: &Path, mut req: Value) -> Result<Value> {
    // Negotiation never changes the body of a persisted, idempotent operation.
    let protocol = req
        .as_object_mut()
        .context("消息格式无效")?
        .remove("protocolVersion");
    let wake_allowed =
        req.as_object_mut().context("消息格式无效")?.remove("wake") != Some(json!(false));
    let action = req["action"].as_str().unwrap_or_default();
    // The setup check only proves that the browser can launch this Host.
    // Never wake the daemon, read the library, or trigger a sync for it.
    if action == "hostInfo" {
        let mut info = json!({"ok":true,"hostVersion":env!("CARGO_PKG_VERSION"),
            "protocolVersion":crate::PROTOCOL_VERSION});
        crate::annotate_build(&mut info);
        return Ok(info);
    }
    if protocol.is_some_and(|p| p != crate::PROTOCOL_VERSION) {
        return Ok(json!({"ok":false,"protocolVersion":crate::PROTOCOL_VERSION,
            "error":"扩展与本机程序协议不兼容，未提交改动。请先升级并核对备份。"}));
    }
    if action == "checkDesktopUpdate" {
        ensure!(!wake_allowed, "更新检查不能唤醒本机服务。");
        return crate::updates::check(&req).await;
    }
    if action == "lookupBinding" {
        return lookup::find(dir, &req);
    }
    // Diagnostics are strictly read-only, even if stopped was not recorded
    // (crash or a clean profile). Never enter the wake or durable inbox path.
    if action == "syncAuditLive" {
        ensure!(!wake_allowed, "联网核对不能唤醒本机服务");
        return send(dir, &req).await.context("未连接本机服务");
    }
    if action == "syncAudit" {
        return send(dir, &req).await.context("未连接本机服务");
    }
    ensure!(
        matches!(
            action,
            "state"
                | "open"
                | "apply"
                | "backup"
                | "watch"
                | "navigationOffline"
                | "navigationCapture"
        ),
        "未知消息"
    );
    // Only a negative reply from the daemon is a known rejection. A transport
    // error can also mean that the commit succeeded and the reply was lost.
    let reply = |mut v: Value| {
        if req["transfer"] == true && v["ok"] == false {
            v["rejected"] = json!(true);
        }
        v
    };
    if let Ok(v) = send(dir, &req).await {
        return Ok(reply(v));
    }
    ensure!(
        !matches!(action, "watch" | "navigationOffline" | "navigationCapture"),
        "服务已断开"
    );
    if (wake_allowed || !dir.join("stopped").exists())
        && wake(dir).await.is_ok()
        && let Ok(v) = send(dir, &req).await
    {
        return Ok(reply(v));
    }
    if action == "apply" && req["transfer"] != true {
        return queue(dir, &req);
    }
    bail!("本地服务已停止。打开导航页或手动同步可启动服务。")
}
pub async fn host(dir: &Path) -> Result<()> {
    let mut input = std::io::stdin();
    let mut output = std::io::stdout();
    loop {
        let mut buf = [0u8; 4];
        match input.read_exact(&mut buf) {
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(()),
            other => other?,
        }
        let len = u32::from_ne_bytes(buf) as usize;
        ensure!(len > 0 && len <= MAX, "无效消息长度");
        let mut data = vec![0u8; len];
        input.read_exact(&mut data)?;
        let result = match serde_json::from_slice(&data) {
            Ok(msg) => relay(dir, msg).await,
            Err(e) => Err(e.into()),
        }
        .unwrap_or_else(|e| json!({"ok":false,"error":e.to_string()}));
        let mut bytes = serde_json::to_vec(&result)?;
        if bytes.len() >= 1024 * 1024 {
            bytes = serde_json::to_vec(&json!({"ok":false,"error":"本机消息超过限制"}))?;
        }
        output.write_all(&(bytes.len() as u32).to_ne_bytes())?;
        output.write_all(&bytes)?;
        output.flush()?;
    }
}
