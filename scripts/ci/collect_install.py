"""Collect a reviewed desktop build for the offline release signer. No network writes."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile
from zipfile import ZipFile

from artifacts import ROOT, check, check_archive, version
from github_release import REPO, COMPANION
from unix_bundle import TARGETS, bundle_name


def digest(data):
    return hashlib.sha256(data).hexdigest()


def get(endpoint, binary=False):
    cmd = ["gh", "api", f"repos/{REPO}/{endpoint}"]
    # Release assets negotiate raw bytes. Actions has a dedicated /zip
    # endpoint which instead requires the normal GitHub API Accept header.
    if binary and endpoint.startswith("releases/assets/"):
        cmd += ["-H", "Accept: application/octet-stream"]
    raw = subprocess.check_output(cmd, timeout=180)
    return raw if binary else json.loads(raw)


def check_package(raw, target, release):
    def same(data, source):
        # PowerShell checkout line endings can differ across builders.
        original = (ROOT / source).read_bytes()
        if source.endswith(".ps1"):
            data = data.replace(b"\r\n", b"\n")
            original = original.replace(b"\r\n", b"\n")
        check(data == original, "Different installer script: " + source)

    if target == "windows-x64":
        prefix = f"Yopo-{release}-Windows-x64-Store/"
        with ZipFile(io.BytesIO(raw)) as z:
            check_archive(z)
            for name in ["install.ps1", "windows-manage.ps1", "scripts/register-host.ps1"]:
                same(z.read(prefix + name), "scripts/" + Path(name).name)
            check(z.read(prefix + "yopo.exe").startswith(b"MZ"), "Missing Windows binary")
        return
    prefix = bundle_name(release, target).removesuffix(".tar.gz")
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tar:
        check(len(tar.getnames()) == len(set(tar.getnames())), "Duplicate archive entries")
        for item in tar:
            check((item.name == prefix or item.name.startswith(prefix + "/")) and
                  not set(item.name.split("/")).intersection({"..", "."}) and
                  (item.isfile() or item.isdir()), "Unexpected archive member")
        for name, source in [("bootstrap.sh", "scripts/install.sh"), ("install.sh", "packaging/unix/install.sh"),
                             ("uninstall.sh", "packaging/unix/uninstall.sh")]:
            same(tar.extractfile(f"{prefix}/{name}").read(), source)
        exe = "yopo" if target.startswith("linux") else "Yopo.app/Contents/MacOS/yopo"
        header = tar.extractfile(f"{prefix}/{exe}").read(20)
        if target.startswith("linux"):
            check(header.startswith(b"\x7fELF\x02\x01") and int.from_bytes(header[18:20], "little")
                  == (183 if target.endswith("arm64") else 62), "Wrong Linux architecture")
        else:
            check(header[:4] == bytes.fromhex("cffaedfe") and int.from_bytes(header[4:8], "little")
                  == (0x100000C if target.endswith("arm64") else 0x1000007), "Wrong macOS architecture")


def from_run(run_id, head, release):
    run = get(f"actions/runs/{run_id}")
    check(run["event"] == "push" and run["path"] == ".github/workflows/build.yml" and
          run["head_sha"] == head and run["head_repository"]["full_name"] == REPO and
          run["conclusion"] == "success", "Expected a successful push build of the current commit")
    artifacts = get(f"actions/runs/{run_id}/artifacts")["artifacts"]
    for target in ["windows-x64", *TARGETS]:
        win = target == "windows-x64"
        artifact = "yopo-windows-store" if win else "yopo-unix-" + target
        selected = [item for item in artifacts if item["name"] == artifact and not item["expired"]]
        check(len(selected) == 1, "Missing or ambiguous artifact: " + artifact)
        outer = get(f"actions/artifacts/{selected[0]['id']}/zip", True)
        check("sha256:" + digest(outer) == selected[0]["digest"], "Artifact digest mismatch")
        name = COMPANION if win else bundle_name(release, target)
        with ZipFile(io.BytesIO(outer)) as z:
            check_archive(z)
            report = json.loads(z.read("report.json"))
            check(report["commit"] == head and report["version"] == release and not report["tag"],
                  "Build report mismatch")
            raw = z.read(name)
            check(report["files"][name] == {"sha256": digest(raw), "bytes": len(raw)}, "Build file mismatch")
            yield target, name, raw


def from_release(head, release):
    meta = get("releases/latest")
    check(meta["tag_name"] == "v" + release and not meta["draft"] and not meta["prerelease"],
          "Expected a stable release from the currently checked out tag")
    assets = {a["name"]: a for a in meta["assets"] if a["state"] == "uploaded"}

    def asset(name):
        entry = assets[name]
        raw = get(f"releases/assets/{entry['id']}", True)
        check("sha256:" + digest(raw) == entry["digest"], "Release digest mismatch: " + name)
        return raw

    info = json.loads(asset("report.json"))
    check((info["tag"], info["commit"], info["version"]) == ("v" + release, head, release),
          "Release does not match the current checkout")
    for target in ["windows-x64", *TARGETS]:
        name = COMPANION if target == "windows-x64" else bundle_name(release, target)
        raw = asset(name)
        check(info["files"][name] == {"sha256": digest(raw), "bytes": len(raw)}, "Release file mismatch")
        yield target, name, raw


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--run", type=int, help="Successful branch push run ID")
    mode.add_argument("--latest", action="store_true", help="Latest stable GitHub Release")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    check(not subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT),
          "Use a clean checkout")
    release = get("releases/latest")["tag_name"].removeprefix("v") if args.latest else version()
    check(all(p.isascii() and p.isdigit() for p in release.split(".")) and len(release.split(".")) == 3,
          "Invalid package version")
    files = from_release(head, release) if args.latest else from_run(args.run, head, release)
    report = {"version": release, "tag": "v" + release if args.latest else None, "commit": head, "files": {}}
    args.out.mkdir(exist_ok=False, parents=True)
    for target, filename, raw in files:
        check_package(raw, target, release)
        (args.out / filename).write_bytes(raw)
        report["files"][filename] = {"sha256": digest(raw), "bytes": len(raw)}
        print("Verified", target, filename, digest(raw), flush=True)
    (args.out / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print("Verified five desktop packages from", head)


if __name__ == "__main__":
    main()
