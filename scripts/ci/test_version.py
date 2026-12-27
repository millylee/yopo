import json
import unittest
from unittest.mock import patch
from zipfile import ZipFile
from tempfile import TemporaryDirectory
from pathlib import Path
import tomllib

from artifacts import ROOT, amo_source, git_bytes_archive
from release_version import Release, check_checkout, expected, render


class VersionTests(unittest.TestCase):
    def test_tag_grammar(self):
        self.assertEqual(Release.parse('v1.2.3'), Release('v1.2.3', '1.2.3', False))
        for suffix in ('beta.1', 'rc.10'):
            preview = Release.parse('v0.9.1-' + suffix)
            self.assertTrue(preview.preview)
            self.assertEqual(preview.version, '0.9.1')
        for bad in ('v0.9.0', 'v0.8.1', '1.0.0', 'v1.2', 'v1.00.0', 'v65536.1.1',
                    'v1.0.0-rc.0', 'v1.0.0.0', 'v1.0.0-beta.1+rc', 'v1.0.0\n', 'v1.2.3/a'):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                Release.parse(bad)

    def test_exact_stamping(self):
        version = '123.45.6'
        files = expected(ROOT, Release.parse('v' + version))
        for name, content in files.items():
            if name.endswith('json'):
                self.assertEqual(json.loads(content)['version'], version)
            else:
                crates = tomllib.loads(content.decode())['package']
                packages = crates if isinstance(crates, list) else [crates]
                self.assertEqual([p['version'] for p in packages if p['name'] == 'yopo'], [version])
        damaged = {name: data.decode() for name, data in files.items()}
        damaged['Cargo.lock'] = damaged['Cargo.lock'].replace('123.45.6', '1.0.2')
        with self.assertRaises(ValueError):
            render(damaged, '124.0.0')

    def test_dirty_checkout_is_rejected(self):
        with patch('release_version.git_bytes', return_value=b'src/main.rs\n'):
            with self.assertRaises(ValueError):
                check_checkout(ROOT, Release.parse('v1.2.3'))

    def test_source_scope(self):
        with TemporaryDirectory() as temp:
            archive = Path(temp) / 'review.zip'
            with ZipFile(git_bytes_archive('apps','packages','LICENSE','assets/brand','scripts',
                                           'pnpm-lock.yaml','pnpm-workspace.yaml','package.json')) as src:
                amo_source(src, archive)
            with ZipFile(archive) as z:
                self.assertIn(b'build:firefox', z.read('README.md'))
                self.assertIn('apps/extension/wxt.config.ts', z.namelist())
                self.assertIn('pnpm-lock.yaml', z.namelist())
                self.assertFalse(any(f.startswith(('scripts/', 'tests/', 'src/', 'apps/web/src/'))
                                     for f in z.namelist()))


if __name__ == '__main__':
    unittest.main()
