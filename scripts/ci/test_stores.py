"""Offline tests. All network traffic, GitHub writes and credentials are mocked."""
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import stores
from release_version import Release


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.rel = Release.parse("v0.9.1")
        self.head = "a" * 40
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.files = [Path(temp.name) / n for n in ("extension.zip", "source.zip")]
        for f in self.files:
            f.write_bytes(f.name.encode())
        env = dict(CWS_ACCESS_TOKEN="test", CWS_PUBLISHER_ID="test-publisher", EDGE_CLIENT_ID="test",
                   EDGE_API_KEY="test", AMO_JWT_ISSUER="test", AMO_JWT_SECRET="test", GITHUB_RUN_ID="10")
        # Restoring the entire process environment on Windows can remove
        # intentionally empty Git configuration variables.
        self.env = env
        fake_os = SimpleNamespace(environ=env, getenv=env.get)
        self.start(patch.object(stores, 'os', fake_os))
        self.start(patch('github_release.os', fake_os))
        self.previous = self.start(patch.object(stores, "previous", return_value={}))
        self.api = self.start(patch.object(stores, "api"))
        self.send = self.start(patch.object(stores, "request"))
        self.start(patch("time.sleep"))
        self.start(patch("builtins.print"))

    def start(self, mock):
        self.addCleanup(mock.stop)
        return mock.start()

    def run_channel(self, channel):
        stores.submit(self.rel, self.head, channel, self.files)

    def states(self):
        return [c.args[1]["state"] for c in self.api.call_args_list]

    def paths(self):
        return [(c.args[1], c.args[2]) for c in self.send.call_args_list]

    def test_no_token_no_network(self):
        for ch, key in [("chrome", "CWS_PUBLISHER_ID"), ("edge", "EDGE_API_KEY"),
                        ("firefox", "AMO_JWT_SECRET")]:
            with patch.dict(self.env, {key: ""}), self.assertRaisesRegex(ValueError, key):
                self.run_channel(ch)
            self.send.assert_not_called()
            self.api.assert_not_called()

    def test_chrome_poll_upload_then_submit(self):
        self.send.side_effect = [{}, {"uploadState": "IN_PROGRESS"}, {"lastAsyncUploadState": "IN_PROGRESS"},
                                 {"lastAsyncUploadState": "SUCCEEDED"}, {"state": "PENDING_REVIEW"}]
        self.run_channel("chrome")
        self.assertEqual(self.states(), ["pending", "success"])
        url = "/v2/publishers/test-publisher/items/" + stores.CHROME_ID
        self.assertEqual(self.paths()[1], ("POST", "/upload" + url + ":upload"))
        self.assertEqual(self.paths()[-1], ("POST", url + ":publish"))
        self.assertEqual(self.send.call_args.args[-1], {"publishType":"DEFAULT_PUBLISH", "skipReview":False})

    def test_chrome_invalid_upload_never_publishes(self):
        for state in ({"uploadState":"FAILED"}, {"uploadState":"SUCCEEDED", "crxVersion":"0.9.2"}):
            self.send.side_effect = [{}, state]
            with self.assertRaises(ValueError):
                self.run_channel("chrome")
        self.assertFalse(any(p.endswith(":publish") for _, p in self.paths()))

    def test_chrome_existing_review_does_not_upload(self):
        self.send.return_value = {"submittedItemRevisionStatus":{
            "state":"PENDING_REVIEW", "distributionChannels":[{"crxVersion":"0.9.1"}]}}
        self.run_channel("chrome")
        self.assertEqual(self.states(), ["success"])
        self.assertEqual(len(self.paths()), 1)

    def test_edge_separate_operation_ids(self):
        self.send.side_effect = [{"op":"zip-id"}, {"status":"InProgress"}, {"status":"Succeeded"},
                                 {"op":"submit-id"}, {"status":"Succeeded"}]
        self.run_channel("edge")
        self.assertEqual(self.states(), ["pending", "pending", "success"])
        self.assertEqual(self.paths()[-1], ("GET", stores.EDGE_PATH + "/operations/submit-id"))
        self.assertIn(stores.EDGE_PRODUCT, self.paths()[0][1])
        self.assertNotIn(stores.EDGE_ORIGIN, self.paths()[0][1])
        self.assertIn(stores.EDGE_ORIGIN, self.send.call_args_list[-2].args[4]["notes"])
        self.assertLess(len(stores.notes(self.rel, "Edge")), 2000)

    def test_edge_timeout_only_polls_on_retry(self):
        self.previous.return_value = {"state":"pending", "description":"Edge operation previous"}
        self.send.return_value = {"status":"Succeeded"}
        self.run_channel("edge")
        self.assertEqual(self.paths(), [("GET", stores.EDGE_PATH + "/operations/previous")])
        self.assertEqual(self.states(), ["success"])

    def test_edge_failed_upload_stops(self):
        self.send.side_effect = [{"op":"zip-id"}, {"status":"Failed"}]
        with self.assertRaises(stores.EdgeRejected):
            self.run_channel("edge")
        self.assertEqual(self.states(), ["failure"])
        self.assertEqual(len(self.paths()), 2)

    def test_firefox_listed_version_includes_source(self):
        self.send.side_effect = [None, {"uuid":"example-uuid"}, {"processed":False},
                                 {"processed":True,"valid":True,"channel":"listed","submitted":False},
                                 {"id":123,"version":"0.9.1","channel":"listed"}]
        self.run_channel("firefox")
        self.assertEqual(self.states(), ["pending", "success"])
        self.assertIn(b'listed', self.send.call_args_list[1].args[4])
        self.assertEqual(self.paths()[-1], ("POST","/api/v5/addons/addon/yopo%40local.yopo.app/versions/"))
        data = self.send.call_args.args[4]
        self.assertIn(b'name="source"; filename="source.zip"', data)
        self.assertIn(b'example-uuid', data)
        self.assertIn(b'build:firefox', data)
        self.assertIn(b'v0.9.1/Yopo-Windows-x64-Store.zip', data)

    def test_firefox_validation_blocks_publish(self):
        self.send.side_effect = [None, {"uuid":"test"}, {"processed":True,"valid":False}]
        with self.assertRaisesRegex(ValueError, "validation"):
            self.run_channel("firefox")
        self.assertEqual(self.states(), [])
        self.assertEqual(len(self.paths()), 3)

    def test_duplicate_and_unknown_outcome_never_resubmit(self):
        for channel in stores.CHANNELS:
            self.previous.return_value = {"state":"success"}
            self.run_channel(channel)
            self.previous.return_value = {"state":"pending"}
            with self.assertRaisesRegex(ValueError, "Uncertain"):
                self.run_channel(channel)
        self.send.assert_not_called()

    def test_network_failure_not_treated_as_a_rejection(self):
        self.send.side_effect = [{}, {"uploadState":"SUCCEEDED"}, TimeoutError()]
        with self.assertRaises(TimeoutError):
            self.run_channel("chrome")
        self.assertEqual(self.states(), ["pending"])

    def test_non_release_ref_rejected_before_store_call(self):
        with patch.dict(self.env, {"GITHUB_REF_TYPE":"branch","GITHUB_REPOSITORY":stores.REPO,
                                     "GITHUB_REF_PROTECTED":"true","STORE_CHANNEL":"firefox"}):
            with self.assertRaisesRegex(ValueError, "protected tag"):
                stores.main()
        self.send.assert_not_called()

    def test_edge_location_does_not_redirect_credentials(self):
        self.assertRaises(ValueError, stores.identifier, "https://other.invalid/")
        self.assertRaises(ValueError, stores.identifier, "../other")


if __name__ == "__main__":
    unittest.main()
