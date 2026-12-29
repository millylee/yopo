"""Channel promotion must verify the selected build before downloading executables."""
import unittest
from unittest.mock import patch

import collect_install as ci


class CollectInstallTests(unittest.TestCase):
    def test_only_release_assets_request_octet_stream(self):
        with patch.object(ci.subprocess, 'check_output', return_value=b'test bytes') as gh:
            for route, negotiate in (("actions/artifacts/123/zip", False), ("releases/assets/321", True)):
                self.assertEqual(ci.get(route, binary=True), b'test bytes')
                args = gh.call_args.args[0]
                self.assertEqual("Accept: application/octet-stream" in args, negotiate)

    def test_rejects_wrong_commit_fork_or_failed_run(self):
        head = 'a' * 40
        run = dict(event='push', path='.github/workflows/build.yml', head_sha=head,
                   head_repository={'full_name': ci.REPO}, conclusion='success')
        for change in [dict(head_sha='b' * 40), dict(conclusion='failure'), dict(event='pull_request'),
                       dict(head_repository={'full_name': 'other/repo'})]:
            with patch.object(ci, 'get', return_value={**run, **change}) as api:
                with self.assertRaisesRegex(ValueError, 'successful push build'):
                    list(ci.from_run(123, head, '0.9.0'))
                api.assert_called_once_with('actions/runs/123')

    def test_rejects_unverified_artifact_before_opening_zip(self):
        head = 'a' * 40
        run = dict(event='push', path='.github/workflows/build.yml', head_sha=head,
                   head_repository={'full_name': ci.REPO}, conclusion='success')
        artifacts = {'artifacts': [dict(name='yopo-windows-store', expired=False, id=42,
                                        digest='sha256:' + '0' * 64)]}
        with patch.object(ci, 'get', side_effect=[run, artifacts, b'not the expected file']):
            with self.assertRaisesRegex(ValueError, 'digest mismatch'):
                list(ci.from_run(123, head, '0.9.0'))
