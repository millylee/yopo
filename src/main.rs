mod cli;
mod doctor;
mod installer;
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
mod updates;

use anyhow::{Context, Result, bail, ensure};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::ExitCode,
    sync::{Arc, Mutex, MutexGuard},
};

// Wire compatibility is independent of browser store release numbers.
pub const PROTOCOL_VERSION: u32 = 1;

fn annotate_build(response: &mut serde_json::Value) {
    response["desktopUpdateVersion"] = 1.into();
    response["buildChannel"] = env!("YOPO_BUILD_CHANNEL").into();
    let id = env!("YOPO_BUILD_ID");
    if !id.is_empty() {
        response["buildId"] = id.into();
    }
}

#[derive(Serialize, Deserialize)]
pub struct Session {
    port: u16,
    key: String,
    // Older Native Messaging hosts ignore this field. Legacy daemons without
    // it can still serve browser messages, but can't be stopped by a new CLI.
    executable: Option<PathBuf>,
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
    audit_gate: Mutex<sync::audit::Gate>,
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
            audit_gate: Mutex::default(),
            link_check: tokio::sync::Mutex::new(()),
            session: Session {
                port,
                key: format!("{}{}", store::uuid(), store::uuid()),
                executable: Some(std::env::current_exe()?),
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
    let port = cli::port()?;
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
async fn main() -> Result<ExitCode> {
    let mut args = std::env::args().skip(1);
    let arg = args.next().unwrap_or_else(|| "open".to_owned());
    // Older versions of Finder pass a process serial number on app launch.
    #[cfg(target_os = "macos")]
    let arg = if arg.starts_with("-psn_") && args.len() == 0 {
        "open".to_owned()
    } else {
        arg
    };
    // Browsers supply their own extra arguments (including a Windows HWND).
    let host = arg == "native"
        || arg.starts_with("chrome-extension://")
        || (Path::new(&arg).is_absolute()
            && Path::new(&arg).file_name().and_then(|name| name.to_str())
                == Some("app.yopo.native.json")
            && args.next().as_deref() == Some("yopo@local.yopo.app")
            && args.next().is_none());
    ensure!(
        host || args.len() == 0,
        "参数无效，使用 yopo --help 查看命令"
    );
    let command = if host { "native" } else { &arg };
    match command {
        "--help" | "-h" => {
            println!("yopo [open|serve|native|status|stop|check|probe|start|restart|doctor|update|uninstall|--version]
  open (默认)   启动或复用服务并打开导航页
  start         仅启动后台服务
  restart       重启当前安装的后台服务
  serve         在前台运行服务
  status / stop 查看或停止当前服务，未运行时退出码为 3
  doctor        只读检查服务、本机注册和系统环境
  update        通过本机安装脚本更新
  uninstall     卸载程序，保留用户数据
  native        浏览器 Native Messaging
  check / probe 检查远端同步目录 / 测试远端条件写入");
            return Ok(ExitCode::SUCCESS);
        }
        "--version" | "-V" => {
            println!("yopo {}", env!("CARGO_PKG_VERSION"));
            return Ok(ExitCode::SUCCESS);
        }
        "update" | "uninstall" => return installer::run(command),
        _ => {}
    }
    let dir = match std::env::var_os("YOPO_DATA_DIR") {
        Some(value) => PathBuf::from(value),
        None => directories::BaseDirs::new()
            .context("无法定位用户目录")?
            .data_local_dir()
            .join("Yopo"),
    };
    match command {
        "doctor" => return doctor::run(&dir).await,
        "start" | "restart" | "status" | "stop" => return cli::service(&dir, command).await,
        "open" | "native" | "serve" | "check" | "probe" => {}
        _ => bail!("使用 yopo --help 查看命令"),
    }
    #[cfg(unix)]
    unix::prepare_directory(&dir, command != "open")?;
    #[cfg(not(unix))]
    fs::create_dir_all(&dir)?;
    match command {
        "check" | "probe" => sync::check_directory(&dir, command == "probe").await?,
        "serve" => serve(&dir).await?,
        "native" => native::host(&dir).await?,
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
        _ => unreachable!(),
    }
    Ok(ExitCode::SUCCESS)
}
