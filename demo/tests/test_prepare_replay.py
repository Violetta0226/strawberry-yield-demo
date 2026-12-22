"""Temporary fixtures only; the capture helper never installs a demo archive."""
import base64
import copy
import json
import tempfile
import unittest
from pathlib import Path

from demo.contracts import ContractError
from demo.prepare_replay import PENDING_MANIFEST, unpack_capture
from demo.recorded_replay import read_recorded_replay
from demo.tests.test_recorded_replay import fixture_record


class PrepareReplayTests(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.directory = Path(self.root.name)
        record, self.pixels = fixture_record()
        response = record["frames"][0]["result"]
        self.capture = {"schema_version": 1, "kind": "unreviewed_model_capture", "reviewed": False,
                        "source_name": response["context"]["source_name"],
                        "captured_at": "2026-12-13T00:00:00Z",
                        "frames": [{"image_base64": base64.b64encode(self.pixels).decode("ascii"),
                                    "result": response}], "review_notes": []}
        self.input = self.directory / "capture.json"
        self.output = self.directory / "staging"

    def tearDown(self):
        self.root.cleanup()

    def stage(self, capture):
        self.input.write_text(json.dumps(capture), encoding="utf-8")
        return unpack_capture(self.input, self.output)

    def test_retains_exact_bytes_and_original_result_without_approval(self):
        pending = self.stage(self.capture)
        self.assertEqual(pending.name, PENDING_MANIFEST)
        self.assertFalse((self.output / "manifest.json").exists())
        record = json.loads(pending.read_text(encoding="utf-8"))
        self.assertFalse(record["provenance"]["reviewed"])
        self.assertEqual(record["provenance"]["reviewed_by"], "")
        self.assertEqual(record["frames"][0]["result"], self.capture["frames"][0]["result"])
        self.assertEqual((self.output / record["frames"][0]["file"]).read_bytes(), self.pixels)
        self.assertFalse(read_recorded_replay(pending).manifest["available"])
        # Only the explicit human-edit equivalent in this test fixture makes
        # the format usable by the existing replay gate.
        record["provenance"].update(reviewed=True, reviewed_by="TEST ONLY", reviewed_at="2026-12-13",
                                    source_description="TEST ONLY")
        reviewed = self.output / "manifest.json"
        reviewed.write_text(json.dumps(record), encoding="utf-8")
        self.assertTrue(read_recorded_replay(reviewed).manifest["available"])

    def test_rejects_wrong_hash_non_grass_or_auto_approval_before_writes(self):
        mutations = (
            lambda x: x.update(reviewed=True),
            lambda x: x["frames"][0]["result"]["context"].update(input_sha256="b" * 64),
            lambda x: x["frames"][0]["result"]["adapter"]["capabilities"].update(detection=False),
            lambda x: x["frames"][0]["result"].update(objects=[]),
        )
        for mutate in mutations:
            candidate = copy.deepcopy(self.capture)
            mutate(candidate)
            with self.subTest(candidate=candidate):
                with self.assertRaises(ContractError):
                    self.stage(candidate)
                self.assertFalse(self.output.exists())

    def test_never_overwrites_existing_staging_directory(self):
        self.output.mkdir()
        sentinel = self.output / "manifest.json"
        sentinel.write_text("preserve existing data", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            self.stage(self.capture)
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "preserve existing data")


if __name__ == "__main__":
    unittest.main()
