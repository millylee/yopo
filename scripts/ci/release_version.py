"""Resolve release identity and stamp only a disposable checkout, never the user's branch."""
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import subprocess
import tomllib

ROOT = Path(__file__).resolve().parents[2]
MANIFESTS = ('apps/extension/package.json', 'apps/web/package.json', 'Cargo.toml', 'Cargo.lock')
NUMBER = r'(?:0|[1-9][0-9]{0,4})'
FORMAT = re.compile(rf'v({NUMBER})\.({NUMBER})\.({NUMBER})(?:-(beta|rc)\.([1-9][0-9]{{0,4}}))?')


@dataclass(frozen=True)
class Release:
    tag: str
    version: str
    preview: bool

    @classmethod
    def parse(cls, tag):
        match = FORMAT.fullmatch(tag)
        if not match:
            raise ValueError("Expected vX.Y.Z, vX.Y.Z-beta.N or vX.Y.Z-rc.N")
        parts = match.groups()[:3]
        if any(int(i) > 65535 for i in parts) or tuple(map(int, parts)) <= (0, 9, 0):
            raise ValueError("Choose a new release later than 0.9.0 with components up to 65535")
        return cls(tag, '.'.join(parts), bool(match[4]))


def git_bytes(root, *args):
    return subprocess.check_output(['git', *args], cwd=root)


def render(files, version):
    """Use the numeric part for Chrome, Firefox, Windows and the native protocol."""
    ext, web, cargo, lock = MANIFESTS
    current = tomllib.loads(files[cargo])['package']['version']
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', current):
        raise ValueError('Expected a three-component base version')
    if tuple(map(int, version.split('.'))) < tuple(map(int, current.split('.'))):
        raise ValueError('Release cannot be older than the source version')
    result = {}
    for name in (ext, web):
        if json.loads(files[name])['version'] != current:
            raise ValueError('Web, extension and daemon base versions must agree')
        result[name], count = re.subn(r'(?m)^(\s*"version":\s*")' + re.escape(current) + '"',
                                     lambda m: m[1] + version + '"', files[name], count=1)
        if count != 1:
            raise ValueError(f'Cannot stamp {name}')
    for name in (cargo, lock):
        prefix = r'(?m)^(\[(?:package|\[package\])\]\nname = "yopo"\nversion = ")'
        result[name], count = re.subn(prefix + re.escape(current) + '"',
                                     lambda m: m[1] + version + '"', files[name])
        if count != 1:
            raise ValueError(f'Cannot stamp {name}')
    return {name: data.encode('utf8') for name, data in result.items()}


def expected(root, release):
    original = {n: git_bytes(root, 'show', 'HEAD:' + n).decode('utf8') for n in MANIFESTS}
    return render(original, release.version)


def check_checkout(root, release):
    # Only the four exact, reproducible version substitutions may differ from Git.
    changes = git_bytes(root, 'diff', '--name-only', 'HEAD', '--').decode().splitlines()
    if set(changes) - (set(MANIFESTS) if release else set()):
        raise ValueError('Unexpected changes to tracked build inputs')
    if release:
        for name, contents in expected(root, release).items():
            if (root / name).read_bytes() != contents:
                raise ValueError(f'Unexpected release content in {name}')


def main():
    tag = os.getenv('YOPO_RELEASE_TAG', '')
    if not tag:
        return
    release = Release.parse(tag)
    if os.getenv('GITHUB_ACTIONS') != 'true':
        raise ValueError('Only stamp the temporary Actions checkout')
    if os.getenv('GITHUB_REF_TYPE') == 'tag' and tag != os.environ['GITHUB_REF_NAME']:
        raise ValueError('Tag and build identity differ')
    check_checkout(ROOT, None)
    for name, data in expected(ROOT, release).items():
        (ROOT / name).write_bytes(data)
    check_checkout(ROOT, release)
    print(f'Build {tag} with package version {release.version} (preview={release.preview})')


if __name__ == '__main__':
    main()
