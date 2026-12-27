//! Opt-in checks for saved public web pages. No arbitrary URL input, browser
//! cookies, credentials, redirects, body downloads or environment proxies.
use crate::{App, store};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{collections::HashSet, net::IpAddr, time::Duration};
use url::{Host, Url};

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            a != 0
                && a < 224
                && !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && matches!(b, 18 | 19))
                && !(a == 192 && ((b == 0 && c == 0) || (b == 88 && c == 99)))
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            // Global unicast only. Exclude transition, special-use and documentation networks.
            (0x2000..=0x3fff).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && !(0x3fff == a && b < 0x1000)
        }
    }
}

pub(crate) fn public_link(raw: &str) -> Option<Url> {
    let mut url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let Host::Domain(host) = url.host()? else {
        return None;
    };
    let suffix = host.rsplit('.').next()?;
    if !host.contains('.')
        || host.split('.').any(str::is_empty)
        || host.ends_with(".home.arpa")
        || matches!(
            suffix,
            "local"
                | "localhost"
                | "internal"
                | "test"
                | "invalid"
                | "home"
                | "lan"
                | "onion"
                | "example"
                | "arpa"
        )
    {
        return None;
    }
    url.set_fragment(None);
    Some(url)
}

fn classify(code: u16) -> &'static str {
    match code {
        200..=299 => "ok",
        404 | 410 => "broken",
        _ => "unknown",
    }
}

pub(crate) async fn pinned_client(url: &Url) -> Result<Option<reqwest::Client>> {
    let host = url.host_str().context("无效域名")?;
    let port = url.port_or_known_default().context("无效端口")?;
    let addrs: Vec<_> = tokio::net::lookup_host((host, port)).await?.collect();
    let address = *addrs.first().context("解析地址失败")?;
    if !addrs.iter().all(|a| public_ip(a.ip())) {
        return Ok(None);
    }
    // Pin to a validated result. A second DNS lookup could return a different address.
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .resolve(host, address)
        .timeout(Duration::from_secs(4))
        .build()?;
    Ok(Some(client))
}

async fn check(url: Url) -> Option<Value> {
    let Some(client) = pinned_client(&url).await.ok()? else {
        return Some(json!({"status":"skipped","reason":"非公开网络地址"}));
    };
    let code = client.head(url).send().await.ok()?.status().as_u16();
    Some(json!({"status":classify(code),"code":code}))
}

pub async fn inspect(app: &App, request: &Value) -> Result<Value> {
    ensure!(request["confirmed"] == true, "请确认要检查的网址范围");
    let ids = request["ids"].as_array().context("请选择收藏")?;
    ensure!((1..=20).contains(&ids.len()), "每次可检查 1 至 20 条收藏");
    let targets = {
        let db = app.db()?;
        ensure!(
            request["revision"].as_i64() == Some(store::revision(&db)?),
            "收藏已变化，请重新确认"
        );
        let mut seen = HashSet::new();
        let mut targets = Vec::new();
        for item in ids {
            let id = item.as_str().context("书签 ID 无效")?;
            ensure!(seen.insert(id), "同一书签不可重复选择");
            let url: String = db
                .query_row(
                    "SELECT url FROM nodes WHERE id=? AND kind='bookmark' AND deleted_at IS NULL",
                    [id],
                    |row| row.get(0),
                )
                .context("书签已不存在或不能检查")?;
            targets.push((id, public_link(&url)));
        }
        targets
    };
    let _permit = app
        .link_check
        .try_lock()
        .map_err(|_| anyhow::anyhow!("已有网址检查在进行中"))?;
    let mut results = Vec::new();
    for (id, url) in targets {
        let mut status = if let Some(url) = url {
            tokio::time::timeout(Duration::from_secs(5), check(url))
                .await
                .ok()
                .flatten()
                .unwrap_or_else(|| json!({"status":"unknown","reason":"连接失败或超时"}))
        } else {
            json!({"status":"skipped","reason":"仅支持无登录信息的公开域名和标准端口"})
        };
        status["id"] = json!(id);
        results.push(status);
    }
    Ok(json!({"ok":true,"results":results}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_safe_public_urls_are_eligible() {
        for host in [
            "127.0.0.1",
            "192.168.0.1",
            "10.0.1.1",
            "172.16.0.1",
            "192.0.2.1",
            "100.68.0.1",
            "169.254.169.254",
            "::ffff:8.8.8.8",
            "fc00::1",
            "::1",
            "fe80::4",
            "2001:db8::5",
            "2002::4",
        ] {
            assert!(!public_ip(host.parse().unwrap()), "{host}");
        }
        assert!(public_ip("1.1.1.1".parse().unwrap()));
        assert!(public_ip("2606:4700:4700::1111".parse().unwrap()));
        for url in [
            "https://user:test@example.org/path",
            "http://localhost/",
            "http://router.local/",
            "https://a.test/",
            "http://2130706433/",
            "http://[::1]/",
            "http://local/",
            "https://example.net:8443",
        ] {
            assert!(public_link(url).is_none(), "{url}");
        }
        assert_eq!(
            public_link("https://example.org/a#b").unwrap().as_str(),
            "https://example.org/a"
        );
        assert_eq!(classify(404), "broken");
        assert_eq!(classify(403), "unknown");
        assert_eq!(classify(301), "unknown");
        assert_eq!(classify(200), "ok");
    }
}
