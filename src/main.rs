mod links;
mod model;
mod native;
mod navigation;
mod preferences;
mod remote;
mod server;
mod store;
mod sync;
#[cfg(windows)]
mod tray;
#[cfg(unix)]
mod unix;

use anyhow::{Context, Result, bail, ensure};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};

// Wire compatibility is independent of browser store release numbers.
pub const PROTOCOL_VERSION: u32 = 1;

#[derive(Serialize, Deserialize)]
pub struct Session {
    port: u16,
    key: String,
}
impl Session {
    fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}
pub struct App {
    dir: PathBuf,
    db: Mutex<Connection>,
    sync_lock: tokio::sync::Mutex<()>,
    link_check: tokio::sync::Mutex<()>,
    session: Session,
    stop: tokio::sync::Notify,
    changed: tokio::sync::Notify,
    sync_requested: tokio::sync::Notify,
}
impl App {
    fn db(&self) -> Result<MutexGuard<'_, Connection>> {
        self.db.lock().map_err(|_| anyhow::anyhow!("数据库锁异常"))
    }
    fn new(dir: &Path, port: u16) -> Result<Self> {
        let db = store::open(dir)?;
        preferences::init(&db)?;
        Ok(Self {
            dir: dir.to_path_buf(),
            db: Mutex::new(db),
            sync_lock: tokio::sync::Mutex::new(()),
            link_check: tokio::sync::Mutex::new(()),
            session: Session {
                port,
                key: format!("{}{}", store::uuid(), store::uuid()),
            },
            stop: tokio::sync::Notify::new(),
            changed: tokio::sync::Notify::new(),
            sync_requested: tokio::sync::Notify::new(),
        })
    }
}

async fn serve(dir: &Path) -> Result<()> {
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("daemon.lock"))?;
    lock.try_lock().context("此数据目录已有 Yopo 服务")?;
    let port = std::env::var("YOPO_PORT")
        .unwrap_or_else(|_| "17321".into())
        .parse::<u16>()?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .context("端口已占用，可设置 YOPO_PORT")?;
    let app = Arc::new(App::new(dir, listener.local_addr()?.port())?);
    native::drain(&app)?;
    let tmp = dir.join("session.tmp");
    #[cfg(unix)]
    let mut f = {
        // An interrupted older build may have left a permissive temp file.
        // Replace its directory entry under the lock, never follow a link.
        if tmp.symlink_metadata().is_ok() {
            fs::remove_file(&tmp)?;
        }
        fs::File::create_new(&tmp)?
    };
    #[cfg(not(unix))]
    let mut f = fs::File::create(&tmp)?;
    f.write_all(&serde_json::to_vec(&app.session)?)?;
    f.sync_all()?;
    drop(f);
    fs::rename(tmp, dir.join("session.json"))?;
    let _ = fs::remove_file(dir.join("stopped"));
    println!("Yopo  {}  [{}]", app.session.url(), dir.display());
    #[cfg(windows)]
    let _tray = tray::start(&app);
    let result = server::serve(listener, app).await;
    fs::write(dir.join("stopped"), b"")?;
    let _ = fs::remove_file(dir.join("session.json"));
    result
}

#[tokio::main(worker_threads = 3)]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let arg = args.next().unwrap_or_else(|| "open".to_owned());
    // Older versions of Finder pass a process serial number on app launch.
    #[cfg(target_os = "macos")]
    let arg = if arg.starts_with("-psn_") && args.len() == 0 {
        "open".to_owned()
    } else {
        arg
    };
    if matches!(arg.as_str(), "--help" | "-h") {
        println!("yopo [open|serve|native|status|stop|check|probe]");
        return Ok(());
    }
    let dir = match std::env::var_os("YOPO_DATA_DIR") {
        Some(value) => PathBuf::from(value),
        None => directories::BaseDirs::new()
            .context("无法定位用户目录")?
            .data_local_dir()
            .join("Yopo"),
    };
    #[cfg(unix)]
    unix::prepare_directory(&dir, arg != "open")?;
    #[cfg(not(unix))]
    fs::create_dir_all(&dir)?;
    match arg.as_str() {
        "check" | "probe" => sync::check_directory(&dir, arg == "probe").await?,
        "serve" => serve(&dir).await?,
        "native" => native::host(&dir).await?,
        s if s.starts_with("chrome-extension://") => native::host(&dir).await?,
        // Firefox supplies exactly the absolute native manifest path and Gecko ID.
        // The manifest's allowed_extensions list enforces the browser-side grant.
        s if Path::new(s).is_absolute()
            && Path::new(s).file_name().and_then(|name| name.to_str())
                == Some("app.yopo.native.json")
            && args.next().as_deref() == Some("yopo@local.yopo.app")
            && args.next().is_none() =>
        {
            native::host(&dir).await?
        }
        "open" => {
            let resp = native::wake(&dir).await?;
            let url = resp["url"].as_str().context("无法打开导航页")?;
            ensure!(
                url.starts_with("http://127.0.0.1:") && url[17..].parse::<u16>().is_ok(),
                "本机地址无效"
            );
            println!("{url}");
            #[cfg(unix)]
            unix::open(url).await?;
            #[cfg(windows)]
            std::process::Command::new("explorer.exe")
                .arg(url)
                .spawn()?;
        }
        "status" | "stop" => {
            let resp = native::send(
                &dir,
                &json!({"action":if arg=="status"{"open"}else{"stop"}}),
            )
            .await
            .context("本地服务未运行")?;
            ensure!(resp["ok"] == true, "无法连接服务");
            #[cfg(unix)]
            if arg == "stop" {
                unix::wait_stopped(&dir).await?;
            }
            println!("{resp}");
        }
        _ => bail!("使用 yopo --help 查看命令"),
    }
    Ok(())
}
