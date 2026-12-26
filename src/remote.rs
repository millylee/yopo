//! Conditional reads/writes for a single JSON object. Never include a URL,
//! request headers or the provider's response body in an error returned to UI.
use anyhow::{Result, anyhow, bail, ensure};
use chrono::Utc;
use hmac::{Hmac, Mac};
use reqwest::{Client, Method, Request, Response, StatusCode, header, redirect};
use sha2::{Digest, Sha256};
use std::time::Duration;
use url::{Host, Position, Url};
use uuid::Uuid;

// Deliberately no Debug or Serialize: the secret is only used on the wire.
pub struct RemoteConfig {
    pub kind: String,
    pub endpoint: String,
    pub username: String,
    pub bucket: String,
    pub region: String,
    pub password: String,
}

const MAX_BYTES: usize = 32 * 1024 * 1024;

fn object_url(cfg: &RemoteConfig, space_id: &str) -> Result<Url> {
    let mut url = Url::parse(&cfg.endpoint).map_err(|_| anyhow!("存储地址格式无效"))?;
    let local = match url.host() {
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        Some(Host::Domain("localhost")) => true,
        _ => false,
    };
    ensure!(
        url.scheme() == "https" || (local && url.scheme() == "http"),
        "请使用 HTTPS 存储地址，仅本机回环地址可使用 HTTP"
    );
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "存储地址不能包含凭据、查询参数或片段"
    );
    match cfg.kind.as_str() {
        "webdav" => {
            ensure!(!url.path().ends_with('/'), "WebDAV 地址需指向具体文件");
            ensure!(!cfg.username.contains(':'), "WebDAV 用户名不能包含冒号");
        }
        "s3" => {
            ensure!(url.path() == "/", "请填写 S3 服务根地址，存储桶单独填写");
            let safe = |s: &str| {
                !matches!(s, "" | "." | "..")
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))
            };
            ensure!(
                safe(&cfg.bucket) && safe(space_id),
                "无效的存储桶名称或空间 ID"
            );
            ensure!(cfg.region.is_empty() || safe(&cfg.region), "无效的 S3 区域");
            ensure!(
                safe(&cfg.username) && !cfg.password.is_empty(),
                "请检查 S3 密钥配置"
            );
            // Restrict segments to unreserved bytes so the path sent on the wire
            // is exactly the canonical SigV4 URI, without double-escaping.
            url.set_path(&format!("/{}/yopo/v1/{}.json", cfg.bucket, space_id));
        }
        _ => bail!("未知存储类型"),
    }
    Ok(url)
}

pub fn validate(cfg: &RemoteConfig, space_id: &str) -> Result<()> {
    object_url(cfg, space_id).map(|_| ())
}

fn nutstore_root(url: &Url) -> bool {
    nutstore(url) && url.path() == "/dav/"
}

fn nutstore(url: &Url) -> bool {
    url.origin().ascii_serialization() == "https://dav.jianguoyun.com"
}

fn validate_etag(url: &Url, tag: &str) -> Result<()> {
    // Nutstore can return an opaque validator without the RFC quotes.
    // Only echo a single safe token to that exact origin. The probe must
    // still prove that stale, as well as duplicate, writes are rejected.
    if nutstore(url)
        && (1..=256).contains(&tag.len())
        && tag
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Ok(());
    }
    strong(tag)
}

async fn directory_status(file: &Object<'_>, dir: &Url) -> Result<StatusCode> {
    let response = file
        .client
        .request(Method::from_bytes(b"PROPFIND")?, dir.clone())
        .basic_auth(&file.cfg.username, Some(&file.cfg.password))
        .header("Depth", "0")
        .header(header::CONTENT_TYPE, "application/xml; charset=utf-8")
        .body(r#"<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>"#)
        .send()
        .await
        .map_err(|_| anyhow!("WebDAV 目录连接失败"))?;
    Ok(response.status())
}

pub async fn check_directory(cfg: &RemoteConfig) -> Result<()> {
    ensure!(cfg.kind == "webdav", "仅支持检查 WebDAV 默认存储");
    let file = Object::new(cfg, "default")?;
    let dir = file.url.join(".")?;
    println!(
        "默认目录 PROPFIND: {}",
        directory_status(&file, &dir).await?
    );
    if nutstore_root(&dir) {
        println!(
            "Yopo 子目录 PROPFIND: {}",
            directory_status(&file, &dir.join("Yopo/")?).await?
        );
    }
    Ok(())
}

// Only an explicit user action may create a Nutstore top-level collection.
pub async fn prepare_nutstore(cfg: &RemoteConfig) -> Result<String> {
    let file = Object::new(cfg, "default")?;
    let root = file.url.join(".")?;
    ensure!(
        cfg.kind == "webdav" && nutstore_root(&root),
        "仅适用于坚果云 WebDAV 根目录"
    );
    ensure!(
        directory_status(&file, &root).await?.is_success(),
        "无法访问坚果云根目录，请检查应用密码"
    );
    ensure!(
        file.send(Method::GET, None, None).await?.status() == StatusCode::NOT_FOUND,
        "未能确认根目录中没有旧书签库，已保留原路径"
    );
    let dir = root.join("Yopo/")?;
    match directory_status(&file, &dir).await? {
        StatusCode::NOT_FOUND => {
            let status = file
                .client
                .request(Method::from_bytes(b"MKCOL")?, dir.clone())
                .basic_auth(&cfg.username, Some(&cfg.password))
                .send()
                .await
                .map_err(|_| anyhow!("创建坚果云 Yopo 目录时连接失败"))?
                .status();
            ensure!(
                status.is_success() || status == StatusCode::METHOD_NOT_ALLOWED,
                "创建 Yopo 目录失败（MKCOL HTTP {}），请在坚果云中检查目录权限",
                status.as_u16()
            );
            ensure!(
                directory_status(&file, &dir).await?.is_success(),
                "创建后暂时无法读取 Yopo 目录，请稍后重试"
            );
        }
        code if code.is_success() => (),
        code => bail!("读取 Yopo 目录失败（PROPFIND HTTP {}）", code.as_u16()),
    }
    Ok(dir.to_string())
}

fn strong(tag: &str) -> Result<()> {
    // RFC 9110 entity-tag, ASCII subset. Disallow wildcards and tag lists.
    ensure!(
        tag.len() >= 2
            && tag.starts_with('"')
            && tag.ends_with('"')
            && tag[1..tag.len() - 1]
                .bytes()
                .all(|b| b == 0x21 || (0x23..=0x7e).contains(&b)),
        "需要单个强 ETag，已停止写入"
    );
    Ok(())
}

fn mac(key: &[u8], data: &str) -> Vec<u8> {
    let mut h = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts any key length");
    h.update(data.as_bytes());
    h.finalize().into_bytes().to_vec()
}

// AWS S3 SigV4, single-chunk signed payload. Sign the conditional headers too.
fn sign(req: &mut Request, cfg: &RemoteConfig, timestamp: &str) -> Result<()> {
    let host = req.url()[Position::BeforeHost..Position::AfterPort].to_owned();
    let payload = req
        .body()
        .map(|b| b.as_bytes().ok_or_else(|| anyhow!("S3 不支持流式上传")))
        .transpose()?
        .unwrap_or_default();
    let digest = hex::encode(Sha256::digest(payload));
    let headers = req.headers_mut();
    headers.insert(header::HOST, host.parse()?);
    headers.insert("x-amz-date", timestamp.parse()?);
    headers.insert("x-amz-content-sha256", digest.parse()?);
    let mut names: Vec<_> = headers.keys().map(|k| k.as_str()).collect();
    names.sort_unstable();
    let signed = names.join(";");
    let mut canonical_headers = String::new();
    for key in names {
        canonical_headers.push_str(&format!("{}:{}\n", key, headers[key].to_str()?.trim()));
    }
    let canonical = format!(
        "{}\n{}\n\n{canonical_headers}\n{signed}\n{digest}",
        req.method(),
        req.url().path()
    );
    let day = &timestamp[..8];
    let region = if cfg.region.is_empty() {
        "us-east-1"
    } else {
        cfg.region.as_str()
    };
    let scope = format!("{day}/{region}/s3/aws4_request");
    let to_sign = format!(
        "AWS4-HMAC-SHA256\n{timestamp}\n{scope}\n{}",
        hex::encode(Sha256::digest(canonical))
    );
    let key = [day, region, "s3", "aws4_request"]
        .iter()
        .fold(format!("AWS4{}", cfg.password).into_bytes(), |key, part| {
            mac(&key, part)
        });
    let signature = hex::encode(mac(&key, &to_sign));
    let mut auth = header::HeaderValue::from_str(&format!(
        "AWS4-HMAC-SHA256 Credential={}/{scope},SignedHeaders={signed},Signature={signature}",
        cfg.username
    ))?;
    auth.set_sensitive(true);
    req.headers_mut().insert(header::AUTHORIZATION, auth);
    Ok(())
}

struct Object<'a> {
    cfg: &'a RemoteConfig,
    url: Url,
    client: Client,
}

fn http_error(code: StatusCode) -> anyhow::Error {
    match code.as_u16() {
        409 | 412 => anyhow!("远端版本冲突（HTTP {}），请先重新读取并合并", code.as_u16()),
        401 | 403 => anyhow!("存储鉴权或访问权限不足（HTTP {}）", code.as_u16()),
        300..=399 => anyhow!("存储地址发生重定向，已拒绝跳转"),
        _ => anyhow!("存储请求失败（HTTP {}）", code.as_u16()),
    }
}

fn accepted(status: StatusCode) -> Result<()> {
    match status.as_u16() {
        200 | 201 | 204 => Ok(()),
        _ => Err(http_error(status)),
    }
}

impl<'a> Object<'a> {
    fn new(cfg: &'a RemoteConfig, space_id: &str) -> Result<Self> {
        let url = object_url(cfg, space_id)?;
        let client = Client::builder()
            .redirect(redirect::Policy::none())
            .no_proxy()
            .resolve_to_addrs(
                "localhost",
                &[
                    ([127, 0, 0, 1], 0).into(),
                    ([0, 0, 0, 0, 0, 0, 0, 1], 0).into(),
                ],
            )
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| anyhow!("无法初始化存储客户端"))?;
        Ok(Self { cfg, url, client })
    }

    async fn send(
        &self,
        method: Method,
        tag: Option<&str>,
        data: Option<Vec<u8>>,
    ) -> Result<Response> {
        let mut builder = self.client.request(method.clone(), self.url.clone());
        if let Some(tag) = tag {
            validate_etag(&self.url, tag)?;
            builder = builder.header(header::IF_MATCH, tag);
        } else if method == Method::PUT {
            builder = builder.header(header::IF_NONE_MATCH, "*");
        } else {
            ensure!(method == Method::GET, "缺少写入条件");
            builder = builder.header(header::CACHE_CONTROL, "no-cache");
        }
        if let Some(data) = data {
            ensure!(data.len() <= MAX_BYTES, "同步文件超过 32 MiB 上限");
            builder = builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(data);
        }
        if self.cfg.kind == "webdav" {
            builder = builder.basic_auth(&self.cfg.username, Some(&self.cfg.password));
        }
        let mut req = builder.build().map_err(|_| anyhow!("无法构建存储请求"))?;
        if self.cfg.kind == "s3" {
            sign(
                &mut req,
                self.cfg,
                &Utc::now().format("%Y%m%dT%H%M%SZ").to_string(),
            )?;
        }
        self.client.execute(req).await.map_err(|e| {
            if e.is_timeout() {
                anyhow!("存储请求超时，请重新读取远端状态")
            } else {
                anyhow!("存储连接失败，请检查地址、网络与证书")
            }
        })
    }

    async fn read(&self) -> Result<Option<(String, Vec<u8>)>> {
        let mut res = self.send(Method::GET, None, None).await?;
        match res.status() {
            StatusCode::NOT_FOUND => return Ok(None),
            StatusCode::OK => (),
            status => return Err(http_error(status)),
        }
        let mut tags = res.headers().get_all(header::ETAG).iter();
        let tag = tags
            .next()
            .and_then(|h| h.to_str().ok())
            .ok_or_else(|| anyhow!("远端未提供强 ETag"))?
            .to_owned();
        ensure!(tags.next().is_none(), "远端返回多个 ETag");
        validate_etag(&self.url, &tag)?;
        // Some filesystem-backed DAV servers derive ETags from whole-second mtime
        // and length. If this version was just written, avoid a same-tick rewrite
        // of equally long JSON. The probe still requires the new ETag to differ.
        let fresh = self.cfg.kind == "webdav"
            && res
                .headers()
                .get(header::LAST_MODIFIED)
                .is_some_and(|modified| res.headers().get(header::DATE) == Some(modified));
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| anyhow!("读取远端文件失败"))?
        {
            ensure!(
                bytes.len() + chunk.len() <= MAX_BYTES,
                "同步文件超过 32 MiB 上限"
            );
            bytes.extend_from_slice(&chunk);
        }
        if fresh {
            tokio::time::sleep(Duration::from_millis(1050)).await;
        }
        Ok(Some((tag, bytes)))
    }

    async fn write(&self, tag: Option<&str>, body: Vec<u8>) -> Result<StatusCode> {
        if tag.is_none() && self.cfg.kind == "webdav" && nutstore(&self.url) {
            ensure!(
                !nutstore_root(&self.url.join(".")?),
                "坚果云根目录不能直接存放同步文件，请使用 Yopo 子目录或更改为其他可写文件夹。"
            );
            return self.create_by_move(body).await;
        }
        Ok(self.send(Method::PUT, tag, Some(body)).await?.status())
    }

    // Nutstore ignores If-None-Match:* on PUT. Only publish a new file via
    // a non-overwriting MOVE. Updates still require a tested If-Match.
    async fn create_by_move(&self, body: Vec<u8>) -> Result<StatusCode> {
        let name = format!("yopo-stage-{}.json", Uuid::new_v4());
        let stage = Object {
            cfg: self.cfg,
            url: self.url.join(&name)?,
            client: self.client.clone(),
        };
        accepted(
            stage
                .send(Method::PUT, None, Some(body.clone()))
                .await?
                .status(),
        )
        .map_err(|e| anyhow!("临时文件创建失败：{e}"))?;
        let moved = self
            .client
            .request(Method::from_bytes(b"MOVE")?, stage.url.clone())
            .basic_auth(&self.cfg.username, Some(&self.cfg.password))
            .header("Destination", self.url.as_str())
            .header("Overwrite", "F")
            .send()
            .await
            .map(|r| r.status());
        if let Ok(code) = &moved
            && code.is_success()
        {
            return Ok(*code);
        }
        // Only delete a file at our unique staging path if its bytes still match.
        if let Some((tag, bytes)) = stage.read().await? {
            ensure!(bytes == body, "临时文件内容已变化，已保留 {name}");
            accepted(stage.send(Method::DELETE, Some(&tag), None).await?.status())
                .map_err(|e| anyhow!("未能清理临时文件 {name}：{e}"))?;
        }
        moved.map_err(|_| anyhow!("发布文件时连接中断（MOVE），请重新同步确认"))
    }
}

pub async fn get(cfg: &RemoteConfig, space_id: &str) -> Result<Option<(String, Vec<u8>)>> {
    Object::new(cfg, space_id)?.read().await
}

pub async fn put(
    cfg: &RemoteConfig,
    space_id: &str,
    etag: Option<&str>,
    body: Vec<u8>,
) -> Result<()> {
    accepted(Object::new(cfg, space_id)?.write(etag, body).await?)
        .map_err(|e| anyhow!("上传书签库失败：{e}"))
}

/// Use a random sibling object only. Test both positive and negative cases:
/// some providers accept precondition headers but silently ignore them.
pub async fn probe(cfg: &RemoteConfig, space_id: &str) -> Result<()> {
    let mut file = Object::new(cfg, space_id)?;
    let nonce = Uuid::new_v4();
    let name = format!("yopo-probe-{nonce}.json");
    file.url = file
        .url
        .join(&name)
        .map_err(|_| anyhow!("无法生成探测地址"))?;
    ensure!(file.read().await?.is_none(), "探测对象已存在，取消检测");
    let first = format!(r#"{{"probe":"{nonce}","v":1}}"#).into_bytes();
    let next = format!(r#"{{"probe":"{nonce}","v":2}}"#).into_bytes();
    let status = file.write(None, first.clone()).await?;
    if status == StatusCode::NOT_FOUND && cfg.kind == "webdav" {
        bail!("创建探测文件失败（PUT HTTP 404），请确认 WebDAV 目录已存在且有写入权限");
    }
    accepted(status).map_err(|e| anyhow!("创建同步探测文件失败（PUT）：{e}"))?;
    let result: Result<()> = async {
        let (old, data) = file
            .read()
            .await?
            .ok_or_else(|| anyhow!("无法读回探测文件"))?;
        ensure!(data == first, "读回的探测文件内容不符");
        let duplicate = file.write(None, next.clone()).await?;
        let mechanism = if nutstore(&file.url) {
            "MOVE Overwrite: F"
        } else {
            "If-None-Match"
        };
        // Nutstore reports destination-exists as 409. Require proof the original
        // validator and contents survived before accepting this alternative.
        let move_conflict = nutstore(&file.url)
            && duplicate == StatusCode::CONFLICT
            && file
                .read()
                .await?
                .is_some_and(|(tag, bytes)| tag == old && bytes == first);
        ensure!(
            duplicate == StatusCode::PRECONDITION_FAILED || move_conflict,
            "存储服务未正确执行 {mechanism}（HTTP {}）",
            duplicate.as_u16()
        );
        accepted(file.write(Some(&old), next.clone()).await?)
            .map_err(|e| anyhow!("更新同步探测文件失败（PUT）：{e}"))?;
        let (new, data) = file
            .read()
            .await?
            .ok_or_else(|| anyhow!("无法读回更新后的探测文件"))?;
        ensure!(data == next && new != old, "存储服务未正确更新强 ETag");
        let stale = file.write(Some(&old), first.clone()).await?;
        ensure!(
            stale == StatusCode::PRECONDITION_FAILED,
            "存储服务未正确执行 If-Match（HTTP {}）",
            stale.as_u16()
        );
        Ok(())
    }
    .await;
    // Even on failure, only remove our own verified content with its current tag.
    let cleanup: Result<bool> = async {
        let (tag, data) = file
            .read()
            .await?
            .ok_or_else(|| anyhow!("未找到探测文件"))?;
        ensure!(data == first || data == next, "探测内容已被其他进程修改");
        accepted(file.send(Method::DELETE, Some(&tag), None).await?.status())?;
        Ok(data == next)
    }
    .await;
    match (result, cleanup) {
        (Ok(()), Ok(true)) => Ok(()),
        (Ok(()), Ok(false)) => bail!("存储服务未保留正确的条件写入结果"),
        (Err(e), Ok(_)) => Err(e),
        (check, Err(err)) => bail!(
            "{}，探测文件 {name} 未能安全清理：{err}",
            check
                .err()
                .map(|e| e.to_string())
                .unwrap_or_else(|| "条件写入检测完成".into())
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;
    use http_body_util::{BodyExt, Full};
    use hyper::{body::Incoming, server::conn::http1, service::service_fn};
    use hyper_util::rt::TokioIo;
    use std::{
        collections::HashMap,
        convert::Infallible,
        sync::{Arc, Mutex},
    };

    fn config(kind: &str, endpoint: &str) -> RemoteConfig {
        RemoteConfig {
            kind: kind.into(),
            endpoint: endpoint.into(),
            username: "user".into(),
            password: "secret".into(),
            region: "us-east-1".into(),
            bucket: "books".into(),
        }
    }

    #[test]
    fn validates_endpoints_and_preconditions() {
        for bad in [
            "http://example.org/a.json",
            "http://localhost.example.org/a.json",
            "file:///tmp/a.json",
            "https://user:secret@example.org/a.json",
            "https://example.org/dav/",
            "https://example.org/a.json?token=secret",
        ] {
            let e = validate(&config("webdav", bad), "work").unwrap_err();
            assert!(!format!("{e:?}").contains("secret"));
        }
        validate(&config("webdav", "http://[::1]/a.json"), "work").unwrap();
        for bad in ["", "W/\"weak\"", "*", "\"a\",\"b\"", "\"a\r\nb\""] {
            assert!(strong(bad).is_err());
        }
        let mut cfg = config("s3", "https://example.org");
        assert!(validate(&cfg, "folder/path").is_err());
        cfg.bucket = "..".into();
        assert!(validate(&cfg, "work").is_err());
    }

    #[test]
    fn nutstore_compatibility_is_origin_scoped() {
        let root = Url::parse("https://dav.jianguoyun.com/dav/").unwrap();
        assert!(nutstore_root(&root));
        assert!(!nutstore_root(&root.join("Yopo/").unwrap()));
        assert!(validate_etag(&root, "abc-123").is_ok());
        for unsafe_tag in ["", "W/\"weak\"", "*", "a,b", "a\r\nb"] {
            assert!(validate_etag(&root, unsafe_tag).is_err());
        }
        for other in [
            "https://dav.jianguoyun.com.example.org/dav/",
            "https://dav.jianguoyun.com:9999/dav/",
        ] {
            let url = Url::parse(other).unwrap();
            assert!(!nutstore_root(&url));
            assert!(validate_etag(&url, "abc-123").is_err());
        }
    }

    #[test]
    fn aws_get_object_reference_signature() {
        // Public S3 SigV4 GET Object example, not live credentials.
        // https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sig-v4-header-based-auth.html
        let mut cfg = config("s3", "https://examplebucket.s3.amazonaws.com");
        cfg.username = "AKIAIOSFODNN7EXAMPLE".into();
        cfg.password = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY".into();
        let mut req = Request::new(
            Method::GET,
            Url::parse(&format!("{}/test.txt", cfg.endpoint)).unwrap(),
        );
        req.headers_mut()
            .insert(header::RANGE, "bytes=0-9".parse().unwrap());
        sign(&mut req, &cfg, "20130524T000000Z").unwrap();
        assert!(
            req.headers()[header::AUTHORIZATION]
                .to_str()
                .unwrap()
                .ends_with(
                    "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
                )
        );
    }

    #[derive(Default)]
    struct Store {
        files: HashMap<String, (String, Bytes)>,
        ignore: &'static str,
        paths: Vec<String>,
    }

    async fn serve(
        req: hyper::Request<Incoming>,
        state: Arc<Mutex<Store>>,
    ) -> Result<hyper::Response<Full<Bytes>>, Infallible> {
        let (parts, body) = req.into_parts();
        let data = body.collect().await.unwrap().to_bytes();
        let path = parts.uri.path();
        let mut store = state.lock().unwrap();
        store.paths.push(path.into());
        let headers = &parts.headers;
        let reply = |status| hyper::Response::builder().status(status);
        let empty = |status| Ok(reply(status).body(Full::default()).unwrap());
        let auth = headers[header::AUTHORIZATION].to_str().unwrap();
        if path.starts_with("/books/yopo/v1/") {
            assert!(auth.starts_with("AWS4-HMAC-SHA256 Credential=user/"));
            assert!(auth.contains("/us-east-1/s3/aws4_request"));
            assert_eq!(
                headers["x-amz-content-sha256"],
                hex::encode(Sha256::digest(&data))
            );
        } else {
            assert_eq!(auth, "Basic dXNlcjpzZWNyZXQ=");
        }
        match path {
            "/redirect" => {
                return Ok(reply(307)
                    .header(header::LOCATION, "/bad")
                    .body(Full::default())
                    .unwrap());
            }
            "/weak" => {
                return Ok(reply(200)
                    .header(header::ETAG, "W/\"1\"")
                    .body(Full::default())
                    .unwrap());
            }
            "/denied" => {
                return Ok(reply(403)
                    .body(Full::new(Bytes::from_static(b"secret")))
                    .unwrap());
            }
            _ => {}
        }
        if parts.method.as_str() == "MOVE" {
            assert!(path.contains("/yopo-stage-"));
            assert_eq!(headers["overwrite"], "F");
            let dest = Url::parse(headers["destination"].to_str().unwrap()).unwrap();
            if store.files.contains_key(dest.path()) {
                return empty(409);
            }
            let staged = store.files.remove(path).unwrap();
            store.files.insert(dest.path().into(), staged);
            return empty(201);
        }
        let found = store.files.get(path);
        if parts.method == Method::GET {
            return match found {
                Some((tag, data)) => Ok(reply(200)
                    .header(header::ETAG, tag)
                    .body(Full::new(data.clone()))
                    .unwrap()),
                None => empty(404),
            };
        }
        if let Some(tag) = headers.get(header::IF_MATCH) {
            if store.ignore != "match" && found.is_none_or(|f| tag != &f.0) {
                return empty(412);
            }
        } else {
            assert_eq!(parts.method, Method::PUT);
            assert_eq!(headers[header::IF_NONE_MATCH], "*");
            if store.ignore != "none" && found.is_some() {
                return empty(412);
            }
        }
        if parts.method == Method::DELETE {
            assert!(path.contains("/yopo-probe-") || path.contains("/yopo-stage-"));
            store.files.remove(path);
        } else {
            let tag = format!("\"{}\"", hex::encode(Sha256::digest(&data)));
            store.files.insert(path.into(), (tag, data));
        }
        empty(204)
    }

    async fn mock() -> (String, Arc<Mutex<Store>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(Store::default()));
        let shared = state.clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let state = shared.clone();
                tokio::spawn(async move {
                    let svc = service_fn(move |req| serve(req, state.clone()));
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(socket), svc)
                        .await;
                });
            }
        });
        (base, state)
    }

    #[tokio::test]
    async fn move_preserves_existing_library_and_cleans_our_own_staging_file() -> Result<()> {
        let (base, state) = mock().await;
        let cfg = config("webdav", &format!("{base}/dav/Yopo/yopo-library.json"));
        let file = Object::new(&cfg, "default")?;
        assert_eq!(file.create_by_move(b"original".to_vec()).await?, 201);
        assert_eq!(file.create_by_move(b"other".to_vec()).await?, 409);
        assert_eq!(file.read().await?.unwrap().1, b"original");
        assert_eq!(state.lock().unwrap().files.len(), 1);
        Ok(())
    }

    #[tokio::test]
    async fn dav_and_s3_conditional_roundtrip() -> Result<()> {
        let (base, state) = mock().await;
        for (cfg, path) in [
            (
                config("webdav", &format!("{base}/dav/file.json")),
                "/dav/file.json",
            ),
            (config("s3", &base), "/books/yopo/v1/work.json"),
        ] {
            assert!(get(&cfg, "work").await?.is_none());
            put(&cfg, "work", None, b"[]".to_vec()).await?;
            let (v1, data) = get(&cfg, "work").await?.unwrap();
            assert_eq!(data, b"[]");
            assert!(put(&cfg, "work", None, b"null".to_vec()).await.is_err());
            put(&cfg, "work", Some(&v1), b"{}".to_vec()).await?;
            assert!(
                put(&cfg, "work", Some(&v1), b"null".to_vec())
                    .await
                    .is_err()
            );
            state.lock().unwrap().paths.clear();
            probe(&cfg, "work").await?;
            let db = state.lock().unwrap();
            assert!(db.paths.iter().all(|p| p.contains("/yopo-probe-")));
            assert!(!db.files.keys().any(|p| p.contains("/yopo-probe-")));
            assert_eq!(db.files[path].1.as_ref(), b"{}");
        }
        Ok(())
    }

    #[tokio::test]
    async fn probe_catches_ignored_preconditions_and_cleans_up() {
        let (base, state) = mock().await;
        for ignored in ["none", "match"] {
            state.lock().unwrap().ignore = ignored;
            assert!(probe(&config("s3", &base), "work").await.is_err());
            assert!(state.lock().unwrap().files.is_empty());
        }
    }

    #[tokio::test]
    async fn rejects_redirects_weak_etags_and_credential_echoes() {
        let (base, state) = mock().await;
        for path in ["redirect", "weak", "denied"] {
            let cfg = config("webdav", &format!("{base}/{path}"));
            let e = get(&cfg, "work").await.unwrap_err();
            assert!(!format!("{e:?}").contains("secret"));
        }
        assert_eq!(state.lock().unwrap().paths.len(), 3);
    }
}
