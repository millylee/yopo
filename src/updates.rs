//! On-demand, read-only desktop update metadata. Never fetch installer code,
//! use provider settings or include details of this installation in a request.
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::signature::{RSA_PKCS1_2048_8192_SHA256, RsaPublicKeyComponents};
use serde_json::{Value, json};
use std::{collections::HashSet, time::Duration};

const URL: &str = "https://yopo.milly.me/install/manifest-v1.txt";
const LIMIT: usize = 4096;
// The same pinned 3072-bit release verification key as scripts/install.ps1.
// A fixture test below detects accidental drift during key rotation.
const MODULUS: &str = "ze00WKdUMvSEOorudA7ATGdPAaeBEYWOLKxfw1nxEnDgZaGcE23Opuv1RjuZlA4UQEpAlQDTsJzoDVB0KTDKI9sXeCu+hT/ytq/xWFQlOOte9BEiIlluwu79fHbjhH9nDqrECfrO/0dO7Ar2ZAoxVfFn5KPAhLFjIORdySdod78KeOxygS0Uganf0dVwBUvW5+qfZ+JRSLqpL2gA/2+0Ew5dOOLcfqb4MW1i7J7HEvue0j/Hajre0GETvKIFkSuKQmHatvF3VcrB7O+FrTkZlsPpdIHYvJYzgQ2FE6fxlhUajUlKwlkdZFf9BxKTx8UcMmjbxZi/fiEO5Awm62fIQIABzRBTQ0g3dceraj04tCeFTMLGIADICHuvfGfJLZcx8QnhCCp7ZnvYijBJZhiloH41Q1z+p+sgwAioWuwwOZ8iRX8zssip867UKstQkgpZC14jlwHIslF4fb73kgzL8y87sziHlFP5uCijQCnSLbIztTSmcr7cq24YnKz2pfAJ";
const INVALID: &str = "无效的 Yopo 安装清单";

fn verify(data: &[u8]) -> Result<Value> {
    ensure!(
        data.len() <= LIMIT && data.get(512) == Some(&b'\n'),
        INVALID
    );
    let signature = STANDARD.decode(&data[..512])?;
    let payload = &data[513..];
    RsaPublicKeyComponents {
        n: STANDARD.decode(MODULUS)?,
        e: vec![1, 0, 1],
    }
    .verify(&RSA_PKCS1_2048_8192_SHA256, payload, &signature)
    .map_err(|_| anyhow::anyhow!(INVALID))?;
    parse(std::str::from_utf8(payload)?)
}

fn parse(body: &str) -> Result<Value> {
    let lines: Vec<_> = body
        .strip_suffix('\n')
        .context(INVALID)?
        .split('\n')
        .collect();
    ensure!(lines.len() == 10 && lines[0] == "yopo-install-v1", INVALID);
    let version = lines[1].strip_prefix("version ").context(INVALID)?;
    let build = lines[2].strip_prefix("build ").context(INVALID)?;
    let sequence = lines[3].strip_prefix("sequence ").context(INVALID)?;
    let channel = match lines[4] {
        "source pages" => "preview",
        "source github" => "release",
        _ => anyhow::bail!(INVALID),
    };
    let hex = |s: &str, len: usize| {
        s.len() == len
            && s.bytes()
                .all(|x| x.is_ascii_hexdigit() && !x.is_ascii_uppercase())
    };
    ensure!(
        version.split('.').count() == 3
            && version
                .split('.')
                .all(|s| s.parse::<u16>().is_ok_and(|n| n.to_string() == s))
            && hex(build, 40)
            && sequence.len() == 10
            && !sequence.starts_with('0')
            && sequence.bytes().all(|c| c.is_ascii_digit()),
        INVALID
    );
    let mut platforms = HashSet::new();
    for line in &lines[5..] {
        let (platform, rest) = line.split_once(' ').context(INVALID)?;
        let (hash, name) = rest.split_once(' ').context(INVALID)?;
        let expected = match platform {
            "windows-x64" => "Yopo-Windows-x64-Store.zip".to_owned(),
            "linux-x64" | "linux-arm64" | "macos-x64" | "macos-arm64" => {
                format!("yopo-{version}-{platform}.tar.gz")
            }
            _ => anyhow::bail!(INVALID),
        };
        ensure!(
            platforms.insert(platform) && hex(hash, 64) && name == expected,
            INVALID
        );
    }
    Ok(json!({"ok":true, "version":version, "buildId":&build[..8], "buildChannel":channel}))
}

async fn fetch() -> Result<Value> {
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(8))
        .build()?
        .get(URL)
        .send()
        .await?;
    ensure!(response.status() == reqwest::StatusCode::OK, INVALID);
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(data.len() + chunk.len() <= LIMIT, INVALID);
        data.extend_from_slice(&chunk);
    }
    verify(&data)
}

pub async fn check(request: &Value) -> Result<Value> {
    ensure!(
        *request == json!({"action":"checkDesktopUpdate"}),
        "更新检查不接受自定义参数。"
    );
    fetch()
        .await
        .map_err(|_| anyhow::anyhow!("无法核对官网更新清单，请稍后再试。"))
}

#[cfg(test)]
mod tests {
    use super::*;
    const FIXTURE: &str = include_str!("../tests/fixtures/install-v1.txt");

    #[test]
    fn signed_preview_and_key_agree_with_installer() {
        assert!(
            include_str!("../scripts/install.ps1").contains(&format!("$modulus = '{MODULUS}'"))
        );
        let info = verify(FIXTURE.as_bytes()).unwrap();
        assert_eq!(
            info,
            json!({"ok":true, "version":"0.9.0","buildId":"d3bd8290","buildChannel":"preview"})
        );
        let release = FIXTURE[513..].replace("source pages", "source github");
        assert_eq!(parse(&release).unwrap()["buildChannel"], "release");
        assert!(parse(&release.replace("0.9.0", "00.9.0")).is_err());
        assert!(parse(&release.replace("windows-x64", "linux-x64")).is_err());
    }

    #[test]
    fn unsigned_malformed_or_tampered_manifests_are_not_updates() {
        for bad in [
            String::new(),
            FIXTURE[..512].to_owned(),
            "a".repeat(LIMIT + 1),
            FIXTURE.replace("source pages", "source github"),
            FIXTURE.replace("0.9.0", "9.0.0"),
            FIXTURE[513..].to_owned(),
            FIXTURE.replace('\n', "\r\n"),
        ] {
            assert!(verify(bad.as_bytes()).is_err());
        }
    }
}
