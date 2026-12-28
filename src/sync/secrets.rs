//! Keep one random key per data directory in the user's credential store.
//! SQLite retains the versioned ciphertext, so changing credentials or
//! rolling back a configuration update never replaces an existing key.
use crate::remote::RemoteConfig;
use anyhow::{Context, Result, anyhow, bail, ensure};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const SERVICE: &str = "app.yopo.sync.v1";
const VERSION: &[u8] = b"YOPO\x01";
const INVALID: &str = "同步凭据无法解密，请在当前用户和数据目录下重新配置";
const RANDOM_ERROR: &str = "系统随机数不可用，无法保护同步凭据";

fn new_key() -> Result<Zeroizing<Vec<u8>>> {
    let mut key = Zeroizing::new(vec![0u8; 32]);
    getrandom::fill(&mut key).map_err(|_| anyhow!(RANDOM_ERROR))?;
    Ok(key)
}

#[cfg(target_os = "macos")]
fn master_key(account: &str, create: bool) -> Result<Zeroizing<Vec<u8>>> {
    use security_framework::passwords::{PasswordOptions, generic_password, set_generic_password};
    use security_framework_sys::base::errSecItemNotFound;

    const UNAVAILABLE: &str = "无法访问 macOS 钥匙串，请解锁并允许 Yopo 访问";
    match generic_password(PasswordOptions::new_generic_password(SERVICE, account)) {
        Ok(key) => Ok(Zeroizing::new(key)),
        Err(e) if e.code() == errSecItemNotFound => {
            ensure!(create, INVALID);
            let key = new_key()?;
            set_generic_password(SERVICE, account, &key).map_err(|_| anyhow!(UNAVAILABLE))?;
            Ok(key)
        }
        Err(_) => bail!(UNAVAILABLE),
    }
}

#[cfg(target_os = "linux")]
fn master_key(account: &str, create: bool) -> Result<Zeroizing<Vec<u8>>> {
    use dbus_secret_service::{EncryptionType, SecretService};
    use std::collections::HashMap;

    const UNAVAILABLE: &str = "请启动会话 D-Bus 和 Secret Service，并解锁默认密钥环";
    // Background sync must not wait for a desktop unlock dialog under the DB lock.
    let service = SecretService::connect_with_max_prompt_timeout(EncryptionType::Dh, 0)
        .map_err(|_| anyhow!(UNAVAILABLE))?;
    let collection = service
        .get_default_collection()
        .map_err(|_| anyhow!(UNAVAILABLE))?;
    ensure!(
        !collection.is_locked().map_err(|_| anyhow!(UNAVAILABLE))?,
        UNAVAILABLE
    );
    let attributes = HashMap::from([("service", SERVICE), ("account", account)]);
    let items = collection
        .search_items(attributes.clone())
        .map_err(|_| anyhow!(UNAVAILABLE))?;
    match items.as_slice() {
        [item] => Ok(Zeroizing::new(
            item.get_secret().map_err(|_| anyhow!(UNAVAILABLE))?,
        )),
        [] => {
            ensure!(create, INVALID);
            let key = new_key()?;
            collection
                .create_item("Yopo", attributes, &key, false, "application/octet-stream")
                .map_err(|_| anyhow!(UNAVAILABLE))?;
            Ok(key)
        }
        _ => bail!("默认密钥环中有多个匹配的 Yopo 密钥，请检查密钥环"),
    }
}

pub(super) fn protect(
    db: &Connection,
    target: Option<&str>,
    cfg: &RemoteConfig,
    encrypted: Option<&[u8]>,
) -> Result<Vec<u8>> {
    // SQLite supplies the absolute filename. The daemon lock serializes first
    // writes for this profile. Read-only checks must never create a key.
    let path = db
        .path()
        .filter(|s| !s.is_empty())
        .context("无法确定同步凭据所属的数据目录")?;
    let account = hex::encode(Sha256::digest(path.as_bytes()));
    let key = master_key(&account, encrypted.is_none())?;
    crypt(&key, target, cfg, encrypted)
}

fn crypt(
    key: &[u8],
    target: Option<&str>,
    cfg: &RemoteConfig,
    encrypted: Option<&[u8]>,
) -> Result<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new_from_slice(key).map_err(|_| anyhow!(INVALID))?;
    // Authenticate the exact destination as well as the password. Changing
    // an endpoint in SQLite must not send a valid credential to a new host.
    let aad = serde_json::to_vec(&(
        target,
        &cfg.kind,
        &cfg.endpoint,
        &cfg.username,
        &cfg.bucket,
        &cfg.region,
    ))?;
    if let Some(blob) = encrypted {
        let (nonce, msg) = blob
            .strip_prefix(VERSION)
            .and_then(|body| body.split_first_chunk::<24>())
            .context(INVALID)?;
        cipher
            .decrypt(nonce.into(), Payload { msg, aad: &aad })
            .map_err(|_| anyhow!(INVALID))
    } else {
        let mut nonce = XNonce::default();
        getrandom::fill(&mut nonce).map_err(|_| anyhow!(RANDOM_ERROR))?;
        let payload = Payload {
            msg: cfg.password.as_bytes(),
            aad: &aad,
        };
        let ciphertext = cipher
            .encrypt(&nonce, payload)
            .map_err(|_| anyhow!("同步凭据加密失败"))?;
        Ok([VERSION, &nonce, &ciphertext].concat())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> RemoteConfig {
        RemoteConfig {
            kind: "webdav".into(),
            endpoint: "https://example.org/yopo-library.json".into(),
            username: "fixture".into(),
            password: "临时测试密码🔑".into(),
            bucket: String::new(),
            region: String::new(),
        }
    }

    #[test]
    fn encryptions_are_randomized_and_bound_to_the_destination() -> Result<()> {
        let key = new_key()?;
        let mut cfg = config();
        let first = crypt(&key, None, &cfg, None)?;
        let second = crypt(&key, None, &cfg, None)?;
        assert_ne!(first, second);
        let password = std::mem::take(&mut cfg.password);
        assert!(
            !first
                .windows(password.len())
                .any(|w| w == password.as_bytes())
        );
        assert_eq!(crypt(&key, None, &cfg, Some(&first))?, password.as_bytes());
        assert!(crypt(&key, Some("work"), &cfg, Some(&first)).is_err());
        cfg.endpoint.push_str(".changed");
        assert!(crypt(&key, None, &cfg, Some(&first)).is_err());
        Ok(())
    }

    #[test]
    fn rejects_foreign_keys_plaintext_truncation_and_tampering() -> Result<()> {
        let key = new_key()?;
        let cfg = config();
        let blob = crypt(&key, None, &cfg, None)?;
        let rejected = |key: &[u8], val: &[u8]| {
            let err = crypt(key, None, &cfg, Some(val)).unwrap_err();
            assert_eq!(err.to_string(), INVALID);
        };
        rejected(&new_key()?, &blob);
        rejected(&key[..31], &blob);
        rejected(&key, cfg.password.as_bytes());
        for i in 0..blob.len() {
            rejected(&key, &blob[..i]);
            let mut changed = blob.clone();
            changed[i] ^= 1;
            rejected(&key, &changed);
        }
        Ok(())
    }
}
