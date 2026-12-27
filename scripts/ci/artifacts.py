"""Package a clean checkout's outputs without contacting release services."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tomllib
from zipfile import ZIP_DEFLATED, ZipFile

from release_version import MANIFESTS, Release, check_checkout


ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "dist"
EXT = ROOT / "apps/extension"
TARGETS = ("chrome-mv3", "chrome-mv2", "firefox-mv3", "firefox-mv2")


def check(condition, message):
    if not condition:
        raise ValueError(message)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT).decode("utf-8").strip()


def version():
    value = json.loads((EXT / "package.json").read_bytes())["version"]
    check(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", value), "Invalid release version")
    check(json.loads((ROOT / "apps/web/package.json").read_bytes())["version"] == value, "Web version mismatch")
    check(tomllib.loads((ROOT / "Cargo.toml").read_text("utf8"))["package"]["version"] == value,
          "Daemon version mismatch")
    tag = os.getenv("YOPO_RELEASE_TAG")
    if os.getenv("GITHUB_REF_TYPE") == "tag":
        check(tag == os.environ["GITHUB_REF_NAME"], "Build must come from the requested tag")
    if tag:
        check(Release.parse(tag).version == value, "Tag must match all component versions")
    return value


def check_archive(archive):
    names = archive.namelist()
    check(names and len(set(s.casefold() for s in names)) == len(names), "Empty archive or duplicate paths")
    for name in names:
        path = PurePosixPath(name)
        check(not path.is_absolute() and ".." not in path.parts and ":" not in name and "\\" not in name,
              f"Invalid archive path: {name}")
        check(not {"node_modules", ".git", ".env", ".wxt", ".output", "target", "work"} & set(path.parts),
              f"Unexpected generated path: {name}")
        check(path.suffix.lower() not in {".db", ".log", ".pem", ".key", ".pfx", ".p12"},
              f"Unexpected archive content: {name}")
        check((archive.getinfo(name).external_attr >> 16) & 0o170000 != 0o120000, f"Unexpected symlink: {name}")
    check(archive.testzip() is None, "ZIP checksum failure")


def extension_files(target, release):
    path = EXT / ".output" / target
    check(path.is_dir() and not path.is_symlink(), f"Missing browser output: {target}")
    result = {}
    for item in sorted(path.rglob("*")):
        check(not item.is_symlink() and not getattr(item, "is_junction", lambda: False)(), "Linked build input")
        if not item.is_file():
            continue
        name = item.relative_to(path).as_posix()
        check(re.fullmatch(r"(?:[\w.-]+\.html|background\.js|manifest\.json|_locales/[\w-]+/messages\.json|"
                           r"(?:icons|assets|chunks)/[\w.-]+\.(?:png|svg|css|js|webp|woff2))", name),
              f"Unexpected extension file: {name}")
        result[name] = item.read_bytes()
    manifest = json.loads(result["manifest.json"])
    check(manifest["version"] == release and manifest["manifest_version"] == int(target[-1]),
          f"Wrong version: {target}")
    check("key" not in manifest, f"Preview key in store build: {target}")
    check("chrome_url_overrides" not in manifest, f"Unexpected default new-tab override: {target}")
    check(manifest["options_ui"]["page"] == "options.html", "Unexpected options page")
    check(("browser_specific_settings" in manifest) == target.startswith("firefox"), "Wrong target browser")
    for name in ["background.js", "popup.html", "manage.html", "restore.html", "dashboard.html", "options.html",
                 *[f"_locales/{code}/messages.json" for code in ("zh_CN", "zh_TW", "en")]]:
        check(result.get(name), f"Missing or empty: {target}/{name}")
    return result


def windows(output, release, target_dir):
    # Never archive apps/extension itself. Its development install has a
    # different identity and may contain old chunks or machine-specific files.
    portable = DIST / f"yopo-{release}-windows-x64.zip"
    setup = DIST / f"Yopo-Setup-{release}-windows-x64.exe"
    binary = target_dir / "release/yopo.exe"
    check(setup.read_bytes().startswith(b"MZ") and binary.read_bytes().startswith(b"MZ"), "Missing Windows EXE")
    prefix = portable.stem + "/"
    with ZipFile(portable) as package:
        check_archive(package)
        check(package.read(prefix + "yopo.exe") == binary.read_bytes(), "Stale daemon in portable package")
        check(package.read(prefix + "README.md") == (ROOT / "docs/operations.md").read_bytes(), "Stale manual")
        for helper in ("scripts/register-host.ps1", "scripts/set-newtab.ps1"):
            check(package.read(prefix + helper) == (ROOT / helper).read_bytes(), f"Stale script: {helper}")
        for target in TARGETS:
            files = extension_files(target, release)
            filename = output / f"yopo-{release}-{target}.zip"
            with ZipFile(filename, "x", compression=ZIP_DEFLATED) as archive:
                for name, data in files.items():
                    archive.writestr(name, data)
            layout = "extension" if target == "chrome-mv3" else target
            with ZipFile(filename) as archive:
                check_archive(archive)
                check(set(archive.namelist()) == set(files) and "manifest.json" in files, "No root manifest")
                for name, data in files.items():
                    check(archive.read(name) == data == package.read(f"{prefix}apps/{layout}/{name}"),
                          f"Archive mismatch: {target}/{name}")
    shutil.copyfile(portable, output / portable.name)
    shutil.copyfile(setup, output / setup.name)
    shutil.copyfile(binary, output / f"yopo-{release}-windows-x64.exe")

    # Only committed source and build inputs. Do not distribute the Windows
    # preview public key, generated bundles or developer settings for review.
    source = output / f"yopo-{release}-source.zip"
    raw = git_bytes_archive(
        "README.md", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
        "apps/extension", "apps/web", "packages", "assets/brand", "scripts",
        "src", "Cargo.toml", "Cargo.lock", "build.rs", "tests", "docs", "LICENSE",
        ":(exclude)apps/web/app.js", ":(exclude)apps/web/styles.css", ":(exclude)apps/web/index.html")
    with ZipFile(raw) as original, ZipFile(source, "x", compression=ZIP_DEFLATED) as dest:
        for name in original.namelist():
            if not name.endswith("/"):
                dest.writestr(name, (ROOT / name).read_bytes() if name in MANIFESTS else original.read(name))
    with ZipFile(source) as archive:
        check_archive(archive)
        for name in ("pnpm-lock.yaml", "apps/extension/wxt.config.ts", "packages/bookmark-core/src/bridge.ts",
                     "apps/extension/src/entrypoints/background.ts", "apps/extension/package.json"):
            check(archive.read(name) == (ROOT / name).read_bytes(), f"Dirty or missing source: {name}")
        amo_source(archive, output / f"yopo-{release}-amo-source.zip")

    # Keep a stable name for /releases/latest/download. The release tag and
    # extracted directory identify the version. Never bundle the preview key.
    folder = f"Yopo-{release}-Windows-x64-Store"
    companion = output / "Yopo-Windows-x64-Store.zip"
    with ZipFile(companion, "x", compression=ZIP_DEFLATED) as archive:
        for path in (binary, ROOT / "scripts/register-host.ps1", ROOT / "LICENSE"):
            member = "scripts/register-host.ps1" if path.suffix == ".ps1" else path.name
            archive.write(path, f"{folder}/{member}")
        guide = (ROOT / "scripts/ci/companion.txt").read_text(encoding="utf8")
        archive.writestr(f"{folder}/README.txt", guide.replace("{version}", release).encode("utf-8-sig"))
    with ZipFile(companion) as archive:
        check_archive(archive)
        check(archive.read(f"{folder}/yopo.exe") == binary.read_bytes(), "Different companion binary")


def git_bytes_archive(*paths):
    return io.BytesIO(subprocess.check_output(["git", "archive", "--format=zip", "HEAD", "--", *paths], cwd=ROOT))


def amo_source(source, output):
    """Only include inputs needed to reproduce the extension in an empty workspace."""
    with ZipFile(output, "x", compression=ZIP_DEFLATED) as review:
        for name in source.namelist():
            if (name in {"LICENSE", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
                         "apps/web/package.json", "apps/extension/package.json",
                         "apps/extension/tsconfig.json", "apps/extension/wxt.config.ts"}
                    or name.startswith(("apps/extension/src/", "apps/extension/public/"))
                    or re.fullmatch(r"packages/[a-z-]+/(src/.+|tsconfig.json|package.json)", name)
                    or re.fullmatch(r"assets/brand/yopo-(pip-(16|32|48|128)\.png|round-(light|dark)\.svg)", name)):
                review.writestr(name, source.read(name))
        review.writestr("README.md", source.read("scripts/ci/amo-build.md"))
    with ZipFile(output) as review:
        check_archive(review)
        check(review.read("apps/extension/package.json") == (EXT / "package.json").read_bytes(),
              "Reviewer sources do not match the release")


def experimental(output, release, target_dir):
    check(sys.platform in {"linux", "darwin"}, "Experimental builds require Linux or macOS")
    arch = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}[platform.machine().lower()]
    system = "macos" if sys.platform == "darwin" else "linux"
    folder = f"yopo-{release}-{system}-{arch}-experimental"
    note = (
        "Experimental unsigned CLI. Run ./yopo serve to use the loopback navigation page.\n"
        "The Windows native host installer and tray are not included. Remote storage\n"
        "credentials are currently supported only on Windows. Use disposable data.\n"
    ).encode()
    exe = target_dir / "release/yopo"
    check(exe.is_file() and not exe.is_symlink() and os.access(exe, os.X_OK), "Missing CLI executable")
    with tarfile.open(output / (folder + ".tar.gz"), "x:gz") as archive:
        archive.add(exe, arcname=folder + "/yopo", recursive=False)
        info = tarfile.TarInfo(folder + "/README.txt")
        info.size = len(note)
        archive.addfile(info, io.BytesIO(note))


def english_media(output, release):
    bundle = DIST / f"yopo-{release}-store-en.zip"
    sizes = {name+".png": (1280, 800) for name in
             ("00-switch", "01-library", "02-organize", "03-manage", "04-newtab")}
    sizes.update({"promo-440x280.png": (440, 280), "marquee-1400x560.png": (1400, 560)})
    with ZipFile(bundle) as archive:
        check_archive(archive)
        check(set(archive.namelist()) == set(sizes), "Expected the seven English marketing images")
        for name, size in sizes.items():
            png = archive.read(name)
            check(png[:8] == b"\x89PNG\r\n\x1a\n" and struct.unpack(">II", png[16:24]) == size,
                  f"Wrong PNG format or dimensions: {name}")
            check(png == (DIST / "store-media" / "en" / name).read_bytes(), f"Stale English image: {name}")
    shutil.copyfile(bundle, output / bundle.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--experimental-cli", action="store_true")
    parser.add_argument("--with-media", action="store_true", help="Include the reviewed English promo ZIP")
    parser.add_argument("--target-dir", type=Path, default=Path("target"),
                        help="Cargo build directory, relative to the repository root or absolute")
    args = parser.parse_args()
    release = version()
    tag = os.getenv("YOPO_RELEASE_TAG")
    check_checkout(ROOT, Release.parse(tag) if tag else None)
    output = DIST / "ci"
    # Never mix stale files, partial builds or locally signed releases in CI.
    output.mkdir(parents=True, exist_ok=False)
    (experimental if args.experimental_cli else windows)(output, release, (ROOT / args.target_dir).resolve())
    if args.with_media:
        english_media(output, release)
    inventory = {}
    for file in sorted(output.iterdir()):
        inventory[file.name] = {"bytes": file.stat().st_size, "sha256": hashlib.sha256(file.read_bytes()).hexdigest()}
    report = {"version": release, "tag": tag, "commit": git("rev-parse", "HEAD"), "unsigned": True, "files": inventory}
    (output / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf8", newline="\n")
    checksums = "".join(f"{entry['sha256']}  {name}\n" for name, entry in inventory.items())
    (output / "SHA256SUMS").write_text(checksums, encoding="ascii", newline="\n")
    print(checksums, end="")


if __name__ == "__main__":
    main()
