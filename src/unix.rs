//! Desktop launch and process lifetime on macOS and Linux.
use anyhow::{Context, Result, bail, ensure};
use std::{
    env, fs, io,
    os::unix::{
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
        process::CommandExt,
    },
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};
use tokio::time::sleep;

pub fn prepare_directory(dir: &Path, writes_data: bool) -> Result<()> {
    if writes_data {
        // SQLite creates its own journals and WAL files. Apply a private mask
        // before opening a database, but don't pass it to the user's browser.
        // SAFETY: umask takes a mode value only, and is set once per process.
        unsafe { libc::umask(0o077) };
    }
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    let handle = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(dir)?;
    let meta = handle.metadata()?;
    // SAFETY: geteuid takes no parameters and cannot fail.
    ensure!(
        meta.uid() == unsafe { libc::geteuid() },
        "数据目录必须属于当前用户"
    );
    if meta.mode() & 0o077 != 0 {
        // Never silently chmod an arbitrary path such as $HOME or /tmp.
        ensure!(
            env::var_os("YOPO_DATA_DIR").is_none(),
            "请将 YOPO_DATA_DIR 指向仅当前用户可访问的专用目录（权限 700）"
        );
        handle.set_permissions(fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub fn spawn_daemon(cmd: &mut Command) -> Result<()> {
    // Browser launchers can also leave copies of pipes above stderr. Snapshot
    // their numbers before fork, outside the async-signal-safe child hook.
    let fds: Vec<i32> = fs::read_dir("/dev/fd")
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
        .filter(|&fd| fd > 2)
        .collect();
    // SAFETY: only setsid and fcntl run between fork and exec. Marking the
    // descriptors close-on-exec preserves Rust's own spawn-error pipe.
    unsafe {
        cmd.pre_exec(move || {
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            for &fd in &fds {
                libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
            }
            Ok(())
        });
    }
    let mut child = cmd.spawn()?;
    // A long-lived connectNative port may outlive a daemon or a losing
    // concurrent launch. Reap the child without blocking host messages.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub async fn wait_stopped(dir: &Path) -> Result<()> {
    // The authenticated response precedes session cleanup. Wait for the same
    // lock serve() holds across shutdown so an immediate restart is safe.
    let lock = fs::File::open(dir.join("daemon.lock"))?;
    for _ in 0..150 {
        match lock.try_lock() {
            Ok(()) => return Ok(()),
            Err(fs::TryLockError::WouldBlock) => sleep(Duration::from_millis(20)).await,
            Err(fs::TryLockError::Error(e)) => return Err(e.into()),
        }
    }
    bail!("等待本地服务退出超时")
}

pub async fn open(url: &str) -> Result<()> {
    // GUI launchers may supply a minimal PATH. Keep absolute user entries in
    // order, then supply system binaries needed by xdg-open and its helpers.
    let inherited = env::var_os("PATH").unwrap_or_default();
    let path = env::join_paths(
        env::split_paths(&inherited)
            .filter(|p| p.is_absolute())
            .chain(["/usr/bin".into(), "/bin".into()]),
    )?;
    #[cfg(target_os = "macos")]
    let openers: &[(&str, &[&str])] = &[("open", &[])];
    #[cfg(not(target_os = "macos"))]
    let openers: &[(&str, &[&str])] = &[("xdg-open", &[]), ("gio", &["open"])];
    for &(program, args) in openers {
        let mut child = match Command::new(program)
            .args(args)
            .arg(url)
            .env("PATH", &path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            result => result.with_context(|| format!("无法启动 {program}"))?,
        };
        // Some xdg-open implementations stay alive until the browser exits.
        // Report immediate errors without waiting for the browser to close.
        for _ in 0..25 {
            if let Some(status) = child.try_wait()? {
                ensure!(status.success(), "{program} 打开失败，请手动访问 {url}");
                break;
            }
            sleep(Duration::from_millis(20)).await;
        }
        return Ok(());
    }
    bail!("未找到系统浏览器启动工具，请手动访问 {url}")
}
