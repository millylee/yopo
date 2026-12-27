"""Distribution APIs for updates to Yopo's existing public store items only."""
import base64
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import sys
import time
from urllib.parse import quote, urlencode, urlsplit

from artifacts import check
from github_release import (CHANNELS, COMPANION, GECKO, REPO, active_tag, api, gh,
                            release_for_store)

CHROME_ID = "amgcoppimcnphahjpmimgonlleiflgdk"
EDGE_PRODUCT = "f4c2b25b-4861-4acf-b174-d8280a92266d"
EDGE_ORIGIN = "boekofglnhkncggdoiockcnokmbdfeci"
CHROME = "chromewebstore.googleapis.com"
EDGE = "api.addons.microsoftedge.microsoft.com"
FIREFOX = "addons.mozilla.org"
AMO = "/api/v5/addons"
EDGE_PATH = f"/v1/products/{EDGE_PRODUCT}/submissions"
PROVIDERS = {"chrome": CHROME, "edge": EDGE, "firefox": FIREFOX}


class RequestError(RuntimeError):
    def __init__(self, code):
        self.code = code
        super().__init__(f"Store returned HTTP {code}. Check the provider's dashboard.")


class EdgeRejected(RuntimeError):
    """An operation explicitly failed, so no submission is pending."""


def required(key):
    result = os.getenv(key, "").strip()
    check(result, f"Missing {key}. Configure the channel's GitHub environment, then retry only this channel.")
    return result


def request(host, method, path, headers, content=None, content_type="application/json", allowed=(200,)):
    # Never follow redirects carrying store credentials. Do not log response bodies.
    check(host in {*PROVIDERS.values(), "oauth2.googleapis.com"}, "Untrusted endpoint")
    check(path.startswith("/") and not path.startswith("//"), "Invalid path")
    data = json.dumps(content).encode() if isinstance(content, dict) else content
    connection = http.client.HTTPSConnection(host, timeout=45)
    try:
        connection.request(method, path, body=data, headers={
            "User-Agent": "Yopo-release/1", "Accept": "application/json",
            "Content-Type": content_type, **headers})
        response = connection.getresponse()
        if response.status not in allowed:
            raise RequestError(response.status)
        if response.status == 202 and host == EDGE:
            location = response.getheader("Location", "")
            return {"op": identifier(urlsplit(location).path.rstrip("/").rsplit("/", 1)[-1])}
        if response.status == 404:
            return None
        raw = response.read(4_194_305)
        check(len(raw) <= 4_194_304, "Store response too large")
        return json.loads(raw) if raw.strip() else {}
    finally:
        connection.close()


def identifier(value):
    check(isinstance(value, str) and re.fullmatch(r"[0-9a-zA-Z_-]{1,72}", value),
          "Missing or invalid store operation identifier")
    return value


def poll(fetch, done, delay=8, attempts=45):
    for i in range(attempts):
        if i:
            time.sleep(delay)
        result = fetch()
        if done(result):
            return result
    raise RuntimeError("Operation is still pending. Check its status before retrying.")


def notes(rel, browser):
    command = f".\\scripts\\register-host.ps1 -Browser {browser} -Store"
    if browser == "Edge":
        command += f" (Edge CRX ID {EDGE_ORIGIN})"
    return (
        f"Yopo {rel.version} switches work, home and shared bookmarks on the native toolbar. "
        "Use a fresh profile on Windows x64 with browser sync off. No account or payment required. "
        f"Extract the unsigned companion from https://github.com/{REPO}/releases/download/{rel.tag}/{COMPANION} "
        "and review the registration script. In PowerShell from the extracted folder run "
        f"{command}. Start yopo.exe. Add two sample folders and links, check the connection in Yopo, "
        "preview, select one folder in Work, back up and enable. Switch to Home and back to Work. "
        "The unselected folder stays visible. Optional WebDAV/S3 sync and link checks can stay off. "
        f"See https://yopo.milly.me/privacy/{browser.lower()}.html for details."
    )


def chrome_token():
    access = os.getenv("CWS_ACCESS_TOKEN", "").strip()
    if access:
        return access
    fields = dict(client_id=required("CWS_CLIENT_ID"), client_secret=required("CWS_CLIENT_SECRET"),
                  refresh_token=required("CWS_REFRESH_TOKEN"), grant_type="refresh_token")
    res = request("oauth2.googleapis.com", "POST", "/token", {}, urlencode(fields).encode(),
                  "application/x-www-form-urlencoded")
    check(res.get("access_token"), "Chrome OAuth did not issue a token")
    return res["access_token"]


def chrome(rel, files, record):
    publisher = identifier(required("CWS_PUBLISHER_ID"))
    headers = {"Authorization": "Bearer " + chrome_token()}
    item = f"/v2/publishers/{publisher}/items/{CHROME_ID}"

    def status():
        return request(CHROME, "GET", item + ":fetchStatus", headers)

    current = status()
    for key in ("publishedItemRevisionStatus", "submittedItemRevisionStatus"):
        info = current.get(key) or {}
        state = info.get("state")
        versions = [s["crxVersion"] for s in info.get("distributionChannels", [])]
        if state in ("PUBLISHED", "PENDING_REVIEW") and rel.version in versions:
            return "already " + state
        check(state not in ("PENDING_REVIEW", "STAGED"), "Resolve the existing Chrome review first")
        for v in versions:
            check(tuple(map(int, v.split("."))) < tuple(map(int, rel.version.split("."))),
                  "This Chrome version is not newer")
    check(current.get("lastAsyncUploadState") != "IN_PROGRESS", "Previous Chrome upload in progress")
    upload = request(CHROME, "POST", "/upload" + item + ":upload", headers, files[0].read_bytes(),
                     "application/zip")
    state = upload.get("uploadState")
    if state == "IN_PROGRESS":
        state = poll(status, lambda r: r.get("lastAsyncUploadState") in ("SUCCEEDED", "FAILED")
                     )["lastAsyncUploadState"]
    check(state == "SUCCEEDED" and upload.get("crxVersion", rel.version) == rel.version,
          "Chrome did not confirm the expected ZIP")
    record("pending", "Chrome publish requested")
    result = request(CHROME, "POST", item + ":publish", headers,
                     {"publishType": "DEFAULT_PUBLISH", "skipReview": False})
    check(result.get("state") in ("PENDING_REVIEW", "PUBLISHED"), "Check Chrome submission state")
    return result["state"]


def edge_poll(headers, base, op):
    path = f"{base}/operations/{identifier(op)}"
    result = poll(lambda: request(EDGE, "GET", path, headers),
                  lambda r: r.get("status") in ("Succeeded", "Failed"))
    if result["status"] == "Failed":
        raise EdgeRejected("Edge operation failed. Review its ID in Partner Center.")


def edge(rel, files, record, pending_id=None):
    headers = {"Authorization": "ApiKey " + required("EDGE_API_KEY"),
               "X-ClientID": required("EDGE_CLIENT_ID")}
    if not pending_id:
        package = EDGE_PATH + "/draft/package"
        upload = request(EDGE, "POST", package, headers, files[0].read_bytes(), "application/zip", (202,))
        print("Edge upload:", identifier(upload["op"]))
        edge_poll(headers, package, upload["op"])
        record("pending", "Edge publish requested")
        published = request(EDGE, "POST", EDGE_PATH, headers, {"notes": notes(rel, "Edge")}, allowed=(202,))
        pending_id = identifier(published["op"])
        record("pending", "Edge operation " + pending_id)
    print("Edge publish:", identifier(pending_id))
    edge_poll(headers, EDGE_PATH, pending_id)
    return "accepted " + pending_id


def amo_token():
    # Mozilla API v5 uses short-lived HS256 tokens, not the password for the account.
    def encode(value):
        return base64.urlsafe_b64encode(value).rstrip(b"=")
    now = int(time.time())
    payload = {"iss": required("AMO_JWT_ISSUER"), "jti": secrets.token_hex(16),
               "iat": now, "exp": now + 120}
    data = encode(b'{"alg":"HS256","typ":"JWT"}') + b"." + encode(json.dumps(payload).encode())
    signature = hmac.digest(required("AMO_JWT_SECRET").encode(), data, hashlib.sha256)
    return (data + b"." + encode(signature)).decode("ascii")


def multipart(fields):
    boundary = "Yopo" + secrets.token_hex(20)
    chunks = []
    for name, value in fields.items():
        header = f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"'
        if isinstance(value, Path):
            header += f'; filename="{value.name}"\r\nContent-Type: application/zip'
            body = value.read_bytes()
        else:
            body = value.encode("utf8")
        chunks.extend([header.encode() + b"\r\n\r\n", body, b"\r\n"])
    chunks.append(f"--{boundary}--\r\n".encode())
    return b"".join(chunks), "multipart/form-data; boundary=" + boundary


def firefox(rel, files, record):
    versions = f"{AMO}/addon/{quote(GECKO, safe='')}/versions/"

    def headers():
        return {"Authorization": "JWT " + amo_token()}

    def post(path, fields):
        return request(FIREFOX, "POST", path, headers(), *multipart(fields), allowed=(200, 201, 202))

    existing = request(FIREFOX, "GET", versions + rel.version + "/", headers(), allowed=(200, 404))
    if existing:
        check(existing.get("version") == rel.version and existing.get("channel") == "listed"
              and existing.get("file", {}).get("status") in ("public", "awaiting_review", "approved"),
              "An AMO version exists. Check its status before proceeding.")
        return "already submitted"
    uploaded = post(AMO + "/upload/", dict(upload=files[0], channel="listed"))
    upload = identifier(uploaded["uuid"])
    print("Mozilla upload:", upload)
    result = poll(lambda: request(FIREFOX, "GET", f"{AMO}/upload/{upload}/?full_check=true", headers()),
                  lambda r: r.get("processed"))
    check(result.get("valid") and not result.get("submitted") and result["channel"] == "listed",
          "AMO validation failed or this version was already submitted")
    record("pending", "AMO publish requested")
    instructions = (notes(rel, "Firefox") + " Build on Windows x64 with Node 24 and pnpm 10.11.1. "
                    "Run pnpm install --frozen-lockfile and pnpm --filter @yopo/extension build:firefox. "
                    "Compare apps/extension/.output/firefox-mv3/ against the unsigned ZIP. See README.md.")
    result = post(versions, {"upload": upload, "source": files[1], "approval_notes": instructions})
    check(result.get("version") == rel.version and result.get("channel") == "listed",
          "Check the new version in AMO")
    return "version " + identifier(str(result["id"]))


def previous(head, context):
    pages = json.loads(gh("api", "--paginate", "--slurp", f"repos/{REPO}/commits/{head}/statuses?per_page=100"))
    return next((s for p in pages for s in p if s["context"] == context), {})


def submit(rel, head, channel, files):
    # Persist state outside the runner so failed-job retries do not submit twice.
    context = f"yopo/{rel.tag}/{channel}"
    prior = previous(head, context)
    if prior.get("state") == "success":
        print(f"{context} already accepted. Skipping submission.")
        return
    pending_id = None
    if prior.get("state") == "pending":
        op = re.fullmatch(r"Edge operation ([A-Za-z0-9_-]+)", prior.get("description") or "")
        check(channel == "edge" and op, "Uncertain earlier request. Verify the store dashboard before retrying.")
        pending_id = op[1]

    publishing = False

    def record(state, message):
        nonlocal publishing
        api(f"statuses/{head}", {"state": state, "context": context, "description": message,
                                 "target_url": f"https://github.com/{REPO}/actions/runs/{os.environ['GITHUB_RUN_ID']}"})
        publishing = state == "pending"

    try:
        if channel == "edge":
            response = edge(rel, files, record, pending_id)
        elif channel == "chrome":
            response = chrome(rel, files, record)
        else:
            response = firefox(rel, files, record)
    except EdgeRejected:
        record("failure", "Edge operation rejected. Safe to retry after correcting the issue.")
        raise
    except RequestError as e:
        # Do not erase pending records on timeouts, server errors or a failed
        # read of the status of an already submitted operation.
        if publishing and e.code in (400, 401, 403, 413, 422) and channel != "edge":
            record("failure", f"Store rejected the request (HTTP {e.code}).")
        raise
    record("success", "Submitted or already accepted: " + response)
    print(f"{context}: {response}. Check the store for review and public availability.")


def main():
    channel = required("STORE_CHANNEL")
    check(channel in CHANNELS, "Unknown channel")
    rel, head = active_tag()
    event = required("GITHUB_EVENT_NAME")
    check(event == "push" or (event == "workflow_dispatch" and os.getenv("RETRY_STORE") == channel),
          "Unexpected store trigger")
    files = release_for_store(rel, head, channel, Path("verified-release"))
    submit(rel, head, channel, files)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError) as e:
        # Redact unexpected JSON/parser errors and remote response data.
        sys.exit("Invalid provider response" if isinstance(e, json.JSONDecodeError) else str(e))
    except Exception as e:
        sys.exit("Submission not confirmed: " + type(e).__name__ + ". Check the store dashboard.")
