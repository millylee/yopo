//! Read-only checks. Never open the browser, database or credential store.
use crate::{PROTOCOL_VERSION, cli, installer};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::ExitCode,
};

const BROWSERS: [(&str, &str); 3] = [
    ("Chrome", "amgcoppimcnphahjpmimgonlleiflgdk"),
    ("Edge", "boekofglnhkncggdoiockcnokmbdfeci"),
    ("Firefox", "yopo@local.yopo.app"),
];

#[cfg(windows)]
fn manifest(browser: &str) -> Result<Option<PathBuf>> {
    use std::{
        ffi::OsString,
        os::windows::ffi::OsStringExt,
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_SZ, RegGetValueW},
    };
    let vendor = match browser {
        "Chrome" => r"Google\Chrome",
        "Edge" => r"Microsoft\Edge",
        _ => "Mozilla",
    };
    let key: Vec<_> = format!(r"Software\{vendor}\NativeMessagingHosts\app.yopo.native")
        .encode_utf16()
        .chain([0])
        .collect();
    let mut buffer = vec![0u16; 32768];
    let mut size = (buffer.len() * 2) as u32;
    // SAFETY: key is NUL terminated. The output buffer is sized in bytes.
    let code = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            null(),
            RRF_RT_REG_SZ,
            null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if code == ERROR_FILE_NOT_FOUND {
        return Ok(None);
    }
    ensure!(code == ERROR_SUCCESS && size >= 2, "注册表项无效");
    let path = PathBuf::from(OsString::from_wide(&buffer[..size as usize / 2 - 1]));
    ensure!(installer::local_drive(&path), "注册项必须指向本机清单");
    Ok(Some(path))
}

#[cfg(unix)]
fn manifest(browser: &str) -> Result<Option<PathBuf>> {
    let dirs = directories::BaseDirs::new().context("无法定位用户目录")?;
    #[cfg(target_os = "macos")]
    let parent = dirs.data_local_dir().join(match browser {
        "Chrome" => "Google/Chrome/NativeMessagingHosts",
        "Edge" => "Microsoft Edge/NativeMessagingHosts",
        _ => "Mozilla/NativeMessagingHosts",
    });
    #[cfg(not(target_os = "macos"))]
    let parent = match browser {
        "Chrome" => env::var_os("CHROME_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| dirs.config_dir().to_owned())
            .join("google-chrome/NativeMessagingHosts"),
        "Edge" => dirs
            .config_dir()
            .join("microsoft-edge/NativeMessagingHosts"),
        _ => dirs.home_dir().join(".mozilla/native-messaging-hosts"),
    };
    let path = parent.join("app.yopo.native.json");
    Ok(path.try_exists()?.then_some(path))
}

fn registration(browser: &str, id: &str, exe: &Path) -> Result<&'static str> {
    let Some(path) = manifest(browser)? else {
        return Ok("missing");
    };
    let meta = path.symlink_metadata()?;
    ensure!(meta.is_file() && meta.len() <= 65536, "注册清单文件无效");
    let host: Value = serde_json::from_slice(&fs::read(&path)?)?;
    ensure!(
        host["name"] == "app.yopo.native" && host["type"] == "stdio",
        "清单格式无效"
    );
    let target = Path::new(host["path"].as_str().context("缺少程序路径")?);
    #[cfg(windows)]
    let matches = installer::same_path(target, exe)
        || (target == Path::new(r"..\yopo.exe")
            && path
                .parent()
                .and_then(Path::parent)
                .is_some_and(|p| installer::same_path(&p.join("yopo.exe"), exe)));
    #[cfg(unix)]
    let matches = target.is_absolute() && target.canonicalize()? == exe.canonicalize()?;
    if !matches {
        return Ok("wrongExecutable");
    }
    let allowed = if browser == "Firefox" {
        host["allowed_extensions"] == json!([id])
    } else {
        let origin = format!("chrome-extension://{id}/");
        host["allowed_origins"]
            .as_array()
            .is_some_and(|ids| ids.iter().any(|v| v == &origin))
    };
    Ok(if allowed { "ok" } else { "storeIdMissing" })
}

fn system() -> Value {
    #[cfg(windows)]
    {
        json!({"os":"windows", "powershell":installer::powershell().is_ok_and(|p| p.is_file()),
            "note":"未访问 Windows 凭据或验证浏览器启动。"})
    }
    #[cfg(target_os = "macos")]
    {
        json!({"os":"macos", "open":Path::new("/usr/bin/open").is_file(),
            "note":"未访问钥匙串或验证浏览器启动。"})
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = env::var_os("PATH").unwrap_or_default();
        let opener = env::split_paths(&path)
            .filter(|p| p.is_absolute())
            .chain(["/usr/bin".into(), "/bin".into()])
            .any(|p| {
                ["xdg-open", "gio"].iter().any(|name| {
                    p.join(name)
                        .metadata()
                        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
                })
            });
        json!({"os":env::consts::OS, "desktopOpener":opener,
            "sessionBusEnv":env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some(),
            "note":"仅检查 xdg-open/gio 和 D-Bus 环境变量，未连接 Secret Service 或验证图形会话。"})
    }
}

pub async fn run(dir: &Path) -> Result<ExitCode> {
    let exe = env::current_exe()?;
    let mut service = match cli::running(dir).await {
        Ok(Some(service)) => service.info,
        Ok(None) => json!({"status":"stopped", "hint":"运行 yopo start 启动服务"}),
        Err(_) => json!({"status":"error", "hint":"运行 yopo status 检查锁、旧版本或其他安装冲突"}),
    };
    if service["ok"] == true {
        service["status"] = json!("running");
    }
    let mut ok = service["status"] != "error";
    let mut hosts = json!({});
    for (browser, id) in BROWSERS {
        let state = registration(browser, id, &exe).unwrap_or("invalid");
        ok &= matches!(state, "ok" | "missing");
        hosts[browser] = json!({"status":state, "storeId":id});
    }
    let report = json!({
        "ok":ok, "cliVersion":env!("CARGO_PKG_VERSION"), "protocolVersion":PROTOCOL_VERSION,
        "service":service, "managed":installer::script().is_ok(), "system":system(),
        "nativeMessaging":hosts,
        "scope":"仅核对当前用户的注册清单、程序路径和商店 ID，未检测扩展是否安装或启用。"
    });
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(if ok {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    })
}
