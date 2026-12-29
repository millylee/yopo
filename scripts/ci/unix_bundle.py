"""Package the native build on a matching macOS or Linux host."""
import os
from pathlib import Path
import platform
import plistlib
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile


ROOT = Path(__file__).resolve().parents[2]
TARGETS = ("linux-x64", "linux-arm64", "macos-x64", "macos-arm64")


def bundle_name(version, target):
    if target not in TARGETS:
        raise ValueError("Unsupported desktop target")
    return f"yopo-{version}-{target}.tar.gz"


def mac_icon():
    # ICNS entries use the existing brand PNGs, including HiDPI variants.
    sizes = [(b"icp4", 16), (b"icp5", 32), (b"ic07", 128), (b"ic08", 256),
             (b"ic09", 512), (b"ic11", 32), (b"ic13", 256), (b"ic14", 512)]
    entries = bytearray()
    for code, size in sizes:
        data = (ROOT / f"assets/brand/yopo-pip-{size}.png").read_bytes()
        if data[:8] != b"\x89PNG\r\n\x1a\n" or struct.unpack(">II", data[16:24]) != (size, size):
            raise ValueError(f"Invalid app icon at {size}px")
        entries.extend(struct.pack(">4sI", code, len(data) + 8) + data)
    return struct.pack(">4sI", b"icns", len(entries) + 8) + entries


def make_app(app, version, exe):
    contents = app / "Contents"
    (contents / "MacOS").mkdir(parents=True)
    (contents / "Resources").mkdir()
    shutil.copy(exe, contents / "MacOS/yopo")
    (contents / "Resources/Yopo.icns").write_bytes(mac_icon())
    (contents / "Info.plist").write_bytes(plistlib.dumps({
        "CFBundleExecutable": "yopo", "CFBundleIconFile": "Yopo.icns",
        "CFBundleIdentifier": "app.yopo.desktop", "CFBundleName": "Yopo",
        "CFBundlePackageType": "APPL", "CFBundleShortVersionString": version,
        "CFBundleVersion": version, "LSUIElement": True,
    }))
    # An ad hoc signature is not a Developer ID signature or notarization.
    subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", app], check=True)
    subprocess.run(["codesign", "--verify", "--strict", app], check=True)


def package_desktop(output, release, target_dir):
    if sys.platform not in ("linux", "darwin"):
        raise ValueError("Build the desktop archive on its target Unix system")
    arch = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}[platform.machine().lower()]
    system = "macos" if sys.platform == "darwin" else "linux"
    name = bundle_name(release, f"{system}-{arch}")
    exe = target_dir / "release/yopo"
    if not exe.is_file() or exe.is_symlink() or not os.access(exe, os.X_OK):
        raise ValueError("Missing release executable")
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp) / name.removesuffix(".tar.gz")
        folder.mkdir()
        for filename in ("install.sh", "uninstall.sh", "README.txt"):
            shutil.copyfile(ROOT / "packaging/unix" / filename, folder / filename)
            (folder / filename).chmod(0o755 if filename.endswith(".sh") else 0o644)
        shutil.copyfile(ROOT / "scripts/install.sh", folder / "bootstrap.sh")
        (folder / "bootstrap.sh").chmod(0o755)
        shutil.copyfile(ROOT / "LICENSE", folder / "LICENSE")
        if system == "macos":
            make_app(folder / "Yopo.app", release, exe)
        else:
            shutil.copy(exe, folder / "yopo")
            shutil.copyfile(ROOT / "assets/brand/yopo-pip-512.png", folder / "yopo.png")
        with tarfile.open(output / name, "x:gz") as archive:
            archive.add(folder, arcname=folder.name)
