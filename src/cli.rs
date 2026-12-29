//! Service controls never use the browser's auto-wake path. A stale session
//! (e.g. after power loss) must not send a key or a stop command to a reused port.
use crate::{PROTOCOL_VERSION, Session, native};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{env, fs, path::Path, process::ExitCode, time::Duration};
use tokio::time::{sleep, timeout};

pub fn port() -> Result<u16> {
    env::var("YOPO_PORT")
        .unwrap_or_else(|_| "17321".into())
        .parse()
        .context("YOPO_PORT 必须为 0 到 65535 之间的整数")
}

fn locked(dir: &Path) -> Result<bool> {
    let path = dir.join("daemon.lock");
    if !path.try_exists()? {
        return Ok(false);
    }
    #[cfg(unix)]
    crate::unix::validate_directory(dir, false)?;
    ensure!(path.symlink_metadata()?.is_file(), "无效的服务锁文件");
    match fs::File::open(path)?.try_lock() {
        Ok(()) => Ok(false),
        Err(fs::TryLockError::WouldBlock) => Ok(true),
        Err(fs::TryLockError::Error(e)) => Err(e.into()),
    }
}

pub struct Running {
    session: Session,
    pub info: Value,
}

async fn request(session: &Session, action: &str) -> Result<Value> {
    let reply = timeout(
        Duration::from_secs(2),
        native::send_to(session, &json!({"action": action})),
    )
    .await??;
    ensure!(
        reply["ok"] == true && reply["url"] == session.url(),
        "无法验证本地服务响应"
    );
    Ok(reply)
}

pub async fn running(dir: &Path) -> Result<Option<Running>> {
    if !locked(dir)? {
        return Ok(None);
    }
    let path = dir.join("session.json");
    ensure!(
        path.symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() < 65536),
        "服务持有锁但会话不可用，请稍后重试"
    );
    let session: Session = serde_json::from_slice(&fs::read(path)?)?;
    let exe = session
        .executable
        .as_deref()
        .context("旧版服务未记录程序路径，请使用原安装的 yopo stop 或托盘退出后重试")?;
    ensure!(
        crate::installer::same_path(exe, &env::current_exe()?),
        "另一份 Yopo 正在使用此数据目录，请从原安装停止服务"
    );
    let response = request(&session, "open").await.context("服务无响应")?;
    let version = response["daemonVersion"]
        .as_str()
        .context("服务未报告版本")?;
    ensure!(
        response["protocolVersion"] == PROTOCOL_VERSION
            && !version.is_empty()
            && version.len() <= 64
            && version
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".-+".contains(&c)),
        "本地服务协议或版本异常"
    );
    // Do not relay arbitrary fields from the network to diagnostics.
    let info = json!({"ok":true, "url":session.url(), "daemonVersion":version,
                      "protocolVersion":PROTOCOL_VERSION});
    Ok(Some(Running { session, info }))
}

async fn stop(dir: &Path, service: &Running) -> Result<()> {
    // Send to the session we inspected, even if a new daemon wins a race.
    request(&service.session, "stop").await?;
    for _ in 0..250 {
        if !locked(dir)? {
            return Ok(());
        }
        sleep(Duration::from_millis(20)).await;
    }
    bail!("等待本地服务退出超时，请稍后运行 yopo status")
}

pub async fn service(dir: &Path, command: &str) -> Result<ExitCode> {
    let current = running(dir).await?;
    match (command, &current) {
        ("status" | "stop", None) => {
            println!("{}", json!({"ok":false, "status":"stopped"}));
            return Ok(ExitCode::from(3));
        }
        ("status" | "start", Some(service)) => println!("{}", service.info),
        ("stop", Some(service)) => {
            stop(dir, service).await?;
            println!("{}", json!({"ok":true, "url":service.session.url()}));
        }
        _ => {
            let port = port()?;
            // Reject an invalid or occupied replacement port *before* stopping
            // a working daemon. The child still binds the port authoritatively.
            if port != 0 && current.as_ref().is_none_or(|s| s.session.port != port) {
                std::net::TcpListener::bind(("127.0.0.1", port))
                    .context("端口已占用或不可用，请检查 YOPO_PORT")?;
            }
            if let Some(service) = &current {
                stop(dir, service).await?;
            }
            native::spawn_daemon()?;
            for _ in 0..80 {
                sleep(Duration::from_millis(100)).await;
                if let Ok(Some(service)) = running(dir).await {
                    ensure!(
                        port == 0 || port == service.session.port,
                        "服务实际端口与配置不符"
                    );
                    println!("{}", service.info);
                    return Ok(ExitCode::SUCCESS);
                }
            }
            bail!("本地服务启动超时，请运行 yopo serve 查看错误")
        }
    }
    Ok(ExitCode::SUCCESS)
}
