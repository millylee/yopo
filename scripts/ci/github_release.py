"""Publish an immutable set of release assets. No store credentials here."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from zipfile import ZipFile

from artifacts import check, check_archive
from release_version import Release
from unix_bundle import TARGETS, bundle_name

REPO = "millylee/yopo"
GECKO = "yopo@local.yopo.app"
COMPANION = "Yopo-Windows-x64-Store.zip"
CHANNELS = ("chrome", "edge", "firefox")


def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def public_files(v):
    return [COMPANION, f"Yopo-Setup-{v}-windows-x64.exe", *(
        f"yopo-{v}-{target}.zip" for target in (
            "chrome-mv3", "firefox-mv3", "windows-x64", "amo-source", "source", "store-en")),
            *(bundle_name(v, target) for target in TARGETS)]


def collect_desktop(directory, rel, head, report):
    """Read the reports as data only. Never extract or execute a build in a release job."""
    for target in TARGETS:
        folder = directory.parent / "unix" / f"yopo-unix-{target}"
        name = bundle_name(rel.version, target)
        source = folder / name
        info = json.loads((folder / "report.json").read_bytes())
        check((info["tag"], info["commit"], info["version"]) == (rel.tag, head, rel.version),
              f"Wrong build identity for {target}")
        check(list(info["files"]) == [name] and not source.is_symlink() and source.is_file(),
              f"Expected one desktop archive for {target}")
        check(source.stat().st_size > 0 and
              info["files"][name] == {"bytes": source.stat().st_size, "sha256": sha(source)},
              f"Corrupt desktop archive for {target}")
        with source.open("rb") as reader, (directory / name).open("xb") as writer:
            shutil.copyfileobj(reader, writer)
        report["files"][name] = info["files"][name]


def validate_package(path, version, firefox):
    with ZipFile(path) as archive:
        check_archive(archive)
        m = json.loads(archive.read("manifest.json"))
        check(m["version"] == version and m["manifest_version"] == 3, "Wrong store package version")
        check(not set(m).intersection({"key", "update_url", "chrome_url_overrides"}), "Non-store manifest")
        check("nativeMessaging" in m["permissions"], "Missing native messaging")
        if firefox:
            check(m["browser_specific_settings"]["gecko"]["id"] == GECKO, "Unexpected Gecko ID")
        else:
            check("browser_specific_settings" not in m, "Wrong Chromium target")


def prepare(directory, rel, head):
    """Select only explicitly approved assets from this job, independent of local files."""
    report = json.loads((directory / "report.json").read_bytes())
    check(report["tag"] == rel.tag and report["commit"] == head and report["version"] == rel.version,
          "Tag, commit or version mismatch in build report")
    collect_desktop(directory, rel, head, report)
    names = public_files(rel.version)
    for name in names:
        data = report["files"][name]
        f = directory / name
        check(f.is_file() and not f.is_symlink() and f.stat().st_size == data["bytes"] > 0
              and sha(f) == data["sha256"], "Missing or corrupt release asset " + name)
    for browser in ("chrome", "firefox"):
        validate_package(directory / f"yopo-{rel.version}-{browser}-mv3.zip", rel.version, browser == "firefox")
    report["files"] = {name: report["files"][name] for name in names}
    (directory / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf8", newline="\n")
    names.append("report.json")
    (directory / "SHA256SUMS").write_text("".join(f"{sha(directory / n)}  {n}\n" for n in sorted(names)),
                                         encoding="ascii", newline="\n")
    return [directory / name for name in [*names, "SHA256SUMS"]]


def gh(*args, data=None):
    # Keep diagnostics out of the workflow log. Never print a response carrying secrets.
    p = subprocess.run(["gh", *args], input=data, capture_output=True, timeout=180)
    if p.returncode:
        raise RuntimeError(f"GitHub {args[0]} request failed (exit {p.returncode}). Check workflow permissions.")
    return p.stdout


def api(path, body=None):
    args = ["api", f"repos/{REPO}/{path}"]
    if body is not None:
        args += ["--method", "POST", "--input", "-"]
    return json.loads(gh(*args, data=json.dumps(body).encode() if body is not None else None))


def active_tag():
    env = os.environ
    check(env["GITHUB_REPOSITORY"] == REPO and env["GITHUB_REF_TYPE"] == "tag"
          and env.get("GITHUB_REF_PROTECTED") == "true", "Requires a protected tag in the release repository")
    rel = Release.parse(env["GITHUB_REF_NAME"])
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    check(env["GITHUB_SHA"] == head, "Checkout does not match event commit")
    check(subprocess.run(["git", "merge-base", "--is-ancestor", head, "origin/main"]).returncode == 0,
          "Release commit must belong to main")
    obj = api("git/ref/tags/" + rel.tag)["object"]
    if obj["type"] == "tag":
        obj = api("git/tags/" + obj["sha"])["object"]
    check(obj["type"] == "commit" and obj["sha"] == head, "Tag was moved")
    return rel, head


def download(tag, dest, *files):
    dest.mkdir(exist_ok=True, parents=True)
    args = ["release", "download", tag, "--repo", REPO, "--dir", str(dest)]
    for name in files:
        args.extend(["--pattern", name])
    gh(*args)


def verify_remote(remote, rel, head, directory, names):
    check(remote["tag_name"] == rel.tag and remote["prerelease"] == rel.preview, "Release type differs")
    check(not remote["draft"], "Cannot use an incomplete draft. Inspect the draft assets first.")
    digests = {a["name"]: a["digest"] for a in remote["assets"] if a["state"] == "uploaded"}
    for name in [*names, "report.json", "SHA256SUMS"]:
        check(digests.get(name) == "sha256:" + sha(directory / name), f"Invalid release asset {name}")
    r = json.loads((directory / "report.json").read_bytes())
    check((r["tag"], r["version"], r["commit"]) == (rel.tag, rel.version, head), "Wrong published build")
    for name in names:
        check(r["files"][name]["sha256"] == sha(directory / name), "Hash differs from the build report")


def release_for_store(rel, head, channel, directory):
    check(not rel.preview and channel in CHANNELS, "Stable store releases only")
    metadata = api("releases/latest")
    check(metadata["tag_name"] == rel.tag, "A different stable version is current. Refusing stale submission.")
    firefox = channel == "firefox"
    ext = f"yopo-{rel.version}-{'firefox' if firefox else 'chrome'}-mv3.zip"
    names = [ext] + ([f"yopo-{rel.version}-amo-source.zip"] if firefox else [])
    download(rel.tag, directory, *names, "report.json", "SHA256SUMS")
    verify_remote(metadata, rel, head, directory, names)
    validate_package(directory / ext, rel.version, firefox)
    if firefox:
        with ZipFile(directory / names[1]) as z:
            check_archive(z)
            check("README.md" in z.namelist() and "pnpm-lock.yaml" in z.namelist()
                  and json.loads(z.read("apps/extension/package.json"))["version"] == rel.version,
                  "Missing or wrong AMO sources")
    return [directory / n for n in names]


def notes(rel):
    preview = ("**测试版，仅供隔离测试。不会提交到商店，也不会更新正式版下载入口。**\n\n"
               if rel.preview else "")
    return (preview + f"**Windows x64 商店配套程序**  "
            f"[{COMPANION}](https://github.com/{REPO}/releases/download/{rel.tag}/{COMPANION})\n\n"
            "解压后按[安装指南](https://yopo.milly.me/#setup)注册，使用前先备份书签。"
            "Windows 程序未签名。Yopo-Setup 为固定内测 ID 的预览安装器，商店用户请使用上面的 ZIP。\n\n"
            "macOS 和 Linux 可下载与处理器匹配的 tar.gz。解压后阅读 README.txt，运行 ./install.sh。"
            "macOS 应用仅作临时签名，未经 Apple 公证。Linux 远端同步需已解锁的 Secret Service。\n\n"
            f"扩展及程序内部版本为 {rel.version}。附 Firefox 审核源码、英文素材、构建清单与 SHA256SUMS。")


def publish(rel, head, directory):
    # Existing release assets are authoritative. Recompilation can change ZIP timestamps.
    releases = json.loads(gh("api", "--paginate", "--slurp", f"repos/{REPO}/releases?per_page=100"))
    matches = [x for page in releases for x in page if x["tag_name"] == rel.tag]
    if matches:
        check(len(matches) == 1 and not matches[0]["draft"], "Existing draft requires inspection before retry")
        archived = directory.parent / "previous-release"
        download(rel.tag, archived, *public_files(rel.version), "report.json", "SHA256SUMS")
        verify_remote(matches[0], rel, head, archived, public_files(rel.version))
        print("Verified existing Release. No files overwritten.")
        return
    latest = api("releases/latest")
    old = tuple(map(int, latest["tag_name"].removeprefix("v").split(".")))
    check(tuple(map(int, rel.version.split("."))) > old, "New versions must advance the stable release")
    paths = prepare(directory, rel, head)
    args = ["release", "create", rel.tag, "--repo", REPO, "--draft", "--verify-tag",
            "--title", "Yopo " + rel.tag[1:], "--generate-notes", "--notes-start-tag",
            latest["tag_name"], "--notes", notes(rel)]
    if rel.preview:
        args.append("--prerelease")
    gh(*args, *map(str, paths))
    info = json.loads(gh("release", "view", rel.tag, "--repo", REPO, "--json", "assets,isDraft,isPrerelease"))
    check(info["isDraft"] and info["isPrerelease"] == rel.preview, "Unexpected draft")
    check({f["name"]: f["digest"] for f in info["assets"]} ==
          {p.name: "sha256:" + sha(p) for p in paths}, "Draft upload was incomplete")
    gh("release", "edit", rel.tag, "--repo", REPO, "--draft=false",
       "--latest=false" if rel.preview else "--latest")
    remote = api("releases/tags/" + rel.tag)
    verify_remote(remote, rel, head, directory, public_files(rel.version))
    print(f"Published https://github.com/{REPO}/releases/tag/{rel.tag}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    directory = Path("dist/ci")
    if args.dry_run:
        rel = Release.parse(os.environ["YOPO_RELEASE_TAG"])
        head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
        output = directory.parent / "release-rehearsal"
        shutil.copytree(directory, output)
        print("Verified release plan", rel.tag, [p.name for p in prepare(output, rel, head)])
        return
    rel, head = active_tag()
    check(os.environ["GITHUB_EVENT_NAME"] == "push", "Only tag pushes create releases")
    publish(rel, head, directory)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf8") as out:
        print("stable=" + str(not rel.preview).lower(), file=out)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        sys.exit(str(exc))
