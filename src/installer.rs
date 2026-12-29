//! Only dispatch fixed actions to the installer recorded for this executable.
//! No PATH search, command string interpolation or fallback to a remote script.
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::{Command, ExitCode},
};

pub fn same_path(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    if let (Some(a), Some(b)) = (a.to_str(), b.to_str()) {
        return a.eq_ignore_ascii_case(b);
    }
    a == b
}

fn check_path(path: &Path, directory: bool) -> Result<()> {
    let metadata = path.symlink_metadata()?;
    ensure!(
        path.is_absolute()
            && if directory {
                metadata.is_dir()
            } else {
                metadata.is_file()
            },
        "安装路径无效"
    );
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        ensure!(
            metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "安装路径包含重解析点"
        );
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: geteuid has no parameters and cannot fail.
        ensure!(
            metadata.uid() == unsafe { libc::geteuid() } && metadata.mode() & 0o022 == 0,
            "安装路径必须归当前用户所有，且不可由其他用户写入"
        );
    }
    Ok(())
}

fn sha256(file: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut fs::File::open(file)?, &mut hash)?;
    Ok(hex::encode(hash.finalize()))
}

#[cfg(unix)]
pub fn script() -> Result<PathBuf> {
    let dirs = directories::BaseDirs::new().context("无法定位用户目录")?;
    let state = dirs.data_local_dir().join("app.yopo.installer");
    let script = state.join("install.sh");
    let receipt = state.join("receipt");
    check_path(&state, true)?;
    check_path(&script, false)?;
    check_path(&receipt, false)?;

    #[cfg(target_os = "macos")]
    let target = dirs.home_dir().join("Applications/Yopo.app");
    #[cfg(target_os = "macos")]
    let exe = target.join("Contents/MacOS/yopo");
    #[cfg(not(target_os = "macos"))]
    let exe = dirs.home_dir().join(".local/bin/yopo");
    check_path(&exe, false)?;
    ensure!(
        exe.canonicalize()? == env::current_exe()?.canonicalize()?,
        "程序安装路径不同"
    );

    let contents = fs::read_to_string(receipt)?;
    let expected = format!("{} {}", sha256(&script)?, script.display());
    ensure!(
        contents.lines().next() == Some("Yopo installer v1")
            && contents.lines().any(|l| l == expected),
        "安装脚本与安装记录不符"
    );
    // A macOS receipt covers the complete signed app tree. The installer's
    // fingerprint function rechecks that tree before any replacement.
    #[cfg(target_os = "macos")]
    {
        check_path(&target, true)?;
        ensure!(
            contents
                .lines()
                .any(|l| l.split_once(' ').is_some_and(|(hash, path)| {
                    hash.len() == 64
                        && hash.bytes().all(|c| c.is_ascii_hexdigit())
                        && Path::new(path) == target
                })),
            "安装记录缺少 Yopo.app"
        );
    }
    #[cfg(not(target_os = "macos"))]
    {
        let expected = format!("{} {}", sha256(&exe)?, exe.display());
        ensure!(
            contents.lines().any(|l| l == expected),
            "程序与安装记录不符"
        );
    }
    Ok(script)
}

#[cfg(windows)]
pub fn local_drive(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let Some(Component::Prefix(p)) = path.components().next() else {
        return false;
    };
    let Prefix::Disk(letter) = p.kind() else {
        return false;
    };
    let root = [letter as u16, b':' as u16, b'\\' as u16, 0];
    // SAFETY: root is a NUL-terminated UTF-16 drive root. Only removable,
    // fixed or RAM disks qualify; a mapped network drive also has a letter.
    path.is_absolute() && matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 6)
}

#[cfg(windows)]
pub fn script() -> Result<PathBuf> {
    let exe = env::current_exe()?;
    ensure!(
        local_drive(&exe)
            && exe
                .file_name()
                .is_some_and(|s| s.eq_ignore_ascii_case("yopo.exe")),
        "仅支持本机安装的 yopo.exe"
    );
    let root = exe.parent().context("找不到程序目录")?;
    let state = root.join(".yopo-install");
    let script = state.join("install.ps1");
    let receipt = state.join("receipt.json");
    for dir in state.ancestors() {
        check_path(dir, true)?;
    }
    check_path(&receipt, false)?;
    let record: serde_json::Value = serde_json::from_slice(&fs::read(receipt)?)?;
    ensure!(
        record["schema"] == "yopo-windows-v1"
            && record["exe"]
                .as_str()
                .is_some_and(|s| same_path(Path::new(s), &exe)),
        "安装记录与当前程序路径不符"
    );
    for (field, file) in [
        ("exeSha256", &exe),
        ("installerSha256", &script),
        ("managerSha256", &state.join("windows-manage.ps1")),
        ("registrarSha256", &state.join("register-host.ps1")),
    ] {
        check_path(file, false)?;
        let expected = record[field].as_str().context("安装记录缺失摘要")?;
        ensure!(
            expected.eq_ignore_ascii_case(&sha256(file)?),
            "文件与安装记录不符"
        );
    }
    Ok(script)
}

#[cfg(windows)]
pub fn powershell() -> Result<PathBuf> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut dir = [0u16; 1024];
    // SAFETY: the buffer has room for exactly the UTF-16 count passed here.
    let n = unsafe { GetSystemDirectoryW(dir.as_mut_ptr(), dir.len() as u32) } as usize;
    ensure!(n > 0 && n < dir.len(), "无法定位 Windows 系统目录");
    Ok(
        PathBuf::from(OsString::from_wide(&dir[..n]))
            .join(r"WindowsPowerShell\v1.0\powershell.exe"),
    )
}

pub fn run(action: &str) -> Result<ExitCode> {
    let script = script().context(
        "当前程序没有可验证的一键安装记录。请通过 https://yopo.milly.me/ 的安装说明更新，或使用原安装方式卸载。未执行安装脚本。",
    )?;
    #[cfg(windows)]
    let status = {
        let shell = powershell()?;
        Command::new(&shell)
            .current_dir(shell.parent().context("无法定位 PowerShell")?)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "RemoteSigned",
                "-File",
            ])
            .arg(script)
            .args(["-Action", action, "-CallerPid"])
            .arg(std::process::id().to_string())
            .status()?
    };
    #[cfg(unix)]
    let status = Command::new("/bin/sh")
        .current_dir("/")
        .arg(script)
        .arg(format!("--{action}"))
        .status()?;
    Ok(ExitCode::from(
        status.code().and_then(|c| c.try_into().ok()).unwrap_or(1),
    ))
}
