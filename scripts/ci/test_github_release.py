import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import github_release as release
from release_version import Release


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        silent = patch('builtins.print')
        silent.start()
        self.addCleanup(silent.stop)
        workspace = TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.d = Path(workspace.name) / 'ci'
        self.d.mkdir()
        self.rel = Release.parse('v0.9.1')
        self.head = 'a' * 40
        files = release.public_files(self.rel.version)
        for name in files:
            if name.endswith(".tar.gz"):
                continue
            target = self.d / name
            if 'mv3' in name:
                manifest = dict(version='0.9.1', manifest_version=3, permissions=['nativeMessaging'])
                if 'firefox' in name:
                    manifest['browser_specific_settings'] = {'gecko': {'id': release.GECKO}}
                with ZipFile(target, 'w') as z:
                    z.writestr('manifest.json', json.dumps(manifest))
            else:
                target.write_bytes(b'fixture')
        (self.d / 'not-for-release.pem').write_text('not published')
        self.report()

    def report(self):
        info = {'tag': self.rel.tag, 'version': self.rel.version, 'commit': self.head, 'unsigned': True,
                'files': {p.name: {'bytes': p.stat().st_size, 'sha256': release.sha(p)}
                          for p in self.d.iterdir() if p.name not in ('report.json', 'SHA256SUMS')}}
        (self.d / 'report.json').write_text(json.dumps(info))
        for target in release.TARGETS:
            folder = self.d.parent / "unix" / f"yopo-unix-{target}"
            folder.mkdir(parents=True, exist_ok=True)
            name = release.bundle_name(self.rel.version, target)
            (folder / name).write_bytes(target.encode())
            info["files"] = {name: {"bytes": len(target), "sha256": release.sha(folder / name)}}
            (folder / "report.json").write_text(json.dumps(info))

    def test_asset_selection_and_checksums(self):
        paths = release.prepare(self.d, self.rel, self.head)
        names = {p.name for p in paths}
        self.assertEqual(len(names), 14)
        self.assertIn(release.COMPANION, names)
        self.assertNotIn('not-for-release.pem', names)
        self.assertNotIn('not-for-release.pem', (self.d / 'report.json').read_text())
        for line in (self.d / 'SHA256SUMS').read_text().splitlines():
            digest, name = line.split('  ')
            self.assertEqual(digest, hashlib.sha256((self.d / name).read_bytes()).hexdigest())

    def test_reject_mixed_platform_commits(self):
        path = self.d.parent / "unix/yopo-unix-linux-x64/report.json"
        path.write_text(path.read_text().replace(self.head, 'b' * 40))
        with self.assertRaisesRegex(ValueError, 'Wrong build identity'):
            release.prepare(self.d, self.rel, self.head)

    def test_reject_modified_desktop_package(self):
        target = "linux-x64"
        path = self.d.parent / "unix/yopo-unix-linux-x64" / release.bundle_name(self.rel.version, target)
        path.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, 'Corrupt desktop'):
            release.prepare(self.d, self.rel, self.head)

    def test_wrong_tag_commit_or_archive(self):
        for rel, head in [(Release.parse('v0.9.2'), self.head), (self.rel, 'b' * 40)]:
            with self.assertRaises(ValueError):
                release.prepare(self.d, rel, head)
        (self.d / release.COMPANION).write_bytes(b'changed')
        with self.assertRaises(ValueError):
            release.prepare(self.d, self.rel, self.head)

    def test_preview_key_cannot_be_submitted(self):
        with ZipFile(self.d / 'yopo-0.9.1-chrome-mv3.zip', 'w') as z:
            z.writestr('manifest.json', json.dumps(dict(version='0.9.1', manifest_version=3, key='preview')))
        self.report()
        with self.assertRaisesRegex(ValueError, 'Non-store'):
            release.prepare(self.d, self.rel, self.head)

    def test_reject_beta_and_superseded_store_runs(self):
        with patch.object(release, 'api', return_value={'tag_name':'v0.9.2'}):
            for rel in (self.rel, Release.parse('v0.9.1-beta.1')):
                with self.assertRaises(ValueError):
                    release.release_for_store(rel, self.head, 'edge', self.d)

    def test_already_published_reuses_original_bytes(self):
        paths = release.prepare(self.d, self.rel, self.head)
        old = dict(tag_name=self.rel.tag, prerelease=False, draft=False, assets=[
            dict(name=p.name, digest='sha256:'+release.sha(p), state='uploaded') for p in paths])
        with patch.object(release, 'gh', return_value=json.dumps([[old]])) as gh, \
                patch.object(release, 'download') as get:
            def recover(tag, dest, *files):
                dest.mkdir()
                for name in files:
                    (dest / name).write_bytes((self.d / name).read_bytes())
            get.side_effect = recover
            release.publish(self.rel, self.head, self.d)
            self.assertEqual(gh.call_count, 1)
            self.assertEqual(gh.call_args.args[0], 'api')

    def test_no_overwrite_partial_draft(self):
        with patch.object(release, 'gh', return_value='[[{"tag_name":"v0.9.1","draft":true}]]') as gh:
            with self.assertRaisesRegex(ValueError, 'draft'):
                release.publish(self.rel, self.head, self.d)
            self.assertEqual(gh.call_count, 1)

    def test_publish_draft_checks_digests_before_latest(self):
        for preview in (True, False):
            for path in self.d.glob("*.tar.gz"):
                path.unlink()
            self.rel = Release.parse('v0.9.1-beta.1' if preview else 'v0.9.1')
            self.report()

            def draft():
                paths = [self.d / n for n in release.public_files(self.rel.version) + ['SHA256SUMS','report.json']]
                return [{'name':p.name,'digest':'sha256:'+release.sha(p),'state':'uploaded'} for p in paths]

            def run(*cmd):
                if cmd[0] == 'api':
                    return '[[]]'
                if cmd[1] == 'view':
                    return json.dumps(dict(isDraft=True, isPrerelease=preview, assets=draft()))
                return ''

            def query(path):
                if path == 'releases/latest':
                    return {'tag_name':'v0.9.0'}
                return dict(tag_name=self.rel.tag, draft=False, prerelease=preview, assets=draft())

            with patch.object(release, 'gh', side_effect=run) as gh, patch.object(release, 'api', side_effect=query):
                release.publish(self.rel, self.head, self.d)
                create = gh.call_args_list[1].args
                self.assertIn('--draft', create)
                self.assertIn('--verify-tag', create)
                self.assertEqual('--prerelease' in create, preview)
                self.assertIn('--latest=false' if preview else '--latest', gh.call_args.args)
