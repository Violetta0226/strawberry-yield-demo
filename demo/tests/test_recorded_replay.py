"""Use only temporary synthetic fixtures to exercise the replay gate; no demo data."""

import copy
import hashlib
import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from demo import app
from demo.adapters.unconfigured import UnconfiguredAdapter
from demo.recorded_replay import read_recorded_replay
from demo.tests.test_contracts import context, png_bytes


def fixture_record():
    pixels = png_bytes()
    model_hash = "a" * 64
    info = {"name": "TEST ONLY", "version": "fixture", "model_sha256": model_hash,
            "capabilities": {"detection": True, "maturity": True}}
    result = {"status": "ok", "context": dict(context(), input_sha256=hashlib.sha256(pixels).hexdigest()),
              "adapter": info, "objects": [{"id": "TEST", "label": "strawberry", "confidence": .75,
                  "bbox_xyxy": [1, 1, 4, 3], "maturity": {"label": "ripe", "confidence": .75}}],
              "duration_ms": 50}
    record = {"schema_version": 1, "source_name": "TEST ONLY",
              "provenance": {"kind": "recorded_model_inference", "reviewed": True,
                  "reviewed_by": "TEST ONLY", "reviewed_at": "2026-12-13",
                  "model_version": "fixture", "model_sha256": model_hash, "source_description": "TEST ONLY"},
              "frames": [{"file": "test.png", "result": result}]}
    return record, pixels


class ReplayTests(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.directory = Path(self.root.name)
        self.path = self.directory / "manifest.json"
        self.record, self.pixels = fixture_record()
        (self.directory / "test.png").write_bytes(self.pixels)

    def tearDown(self):
        self.root.cleanup()

    def archive(self, record):
        self.path.write_text(json.dumps(record), encoding="utf-8")
        return read_recorded_replay(self.path)

    def test_missing_never_creates_detections(self):
        archive = read_recorded_replay(self.path)
        self.assertFalse(archive.manifest["available"])
        self.assertEqual(archive.manifest["frames"], [])
        self.assertIsNone(archive.frame(0))

    def test_valid_archive_preserves_image_and_actual_fixture_values(self):
        archive = self.archive(self.record)
        self.assertTrue(archive.manifest["available"])
        frame = archive.manifest["frames"][0]
        self.assertEqual(frame["result"]["objects"][0]["confidence"], .75)
        self.assertEqual(frame["result"]["objects"][0]["maturity"]["label"], "ripe")
        self.assertEqual(frame["image_url"], "/api/demo-replay/frame/0")
        self.assertEqual(archive.frame(0), ("image/png", self.pixels))
        # Snapshot is independent of subsequent edits to the local archive.
        (self.directory / "test.png").write_bytes(b"changed")
        self.assertEqual(archive.frame(0), ("image/png", self.pixels))

    def test_reject_unconfirmed_mismatched_and_invalid_archives(self):
        mutators = (
            lambda r: r["provenance"].update(reviewed=False),
            lambda r: r["provenance"].update(kind="cvat_ground_truth"),
            lambda r: r["provenance"].update(model_sha256="b" * 64),
            lambda r: r["frames"][0].update(file="../test.png"),
            lambda r: r["frames"][0]["result"]["context"].update(input_sha256="c" * 64),
            lambda r: r["frames"][0]["result"]["context"].update(width=7),
            lambda r: r["frames"][0]["result"]["objects"][0].update(bbox_xyxy=[0, 0, 999, 2]),
            lambda r: r["frames"][0]["result"]["objects"][0].update(confidence=None),
            lambda r: r["frames"][0]["result"].update(objects=[]),
        )
        for mutate in mutators:
            payload = copy.deepcopy(self.record)
            mutate(payload)
            with self.subTest(payload=payload):
                replay = self.archive(payload)
                self.assertFalse(replay.manifest["available"])
                self.assertEqual(replay.manifest["frames"], [])

    def test_http_routes_only_serve_validated_frames(self):
        self.archive(self.record)
        with patch.object(app, "REPLAY_MANIFEST_PATH", self.path):
            server = app.DemoServer(("127.0.0.1", 0), UnconfiguredAdapter(), [])
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        port = server.server_address[1]
        def get(path, headers=None, method="GET"):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
            try:
                conn.request(method, path, headers=headers or {})
                res = conn.getresponse()
                return res.status, dict(res.getheaders()), res.read()
            finally:
                conn.close()
        try:
            status, _, body = get("/api/demo-replay")
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(body)["available"])
            status, headers, body = get("/api/demo-replay/frame/0")
            self.assertEqual(status, 200)
            self.assertEqual(headers["Content-Type"], "image/png")
            self.assertEqual(body, self.pixels)
            self.assertEqual(get("/api/demo-replay/frame/0", method="HEAD")[2], b"")
            self.assertEqual(get("/api/demo-replay/frame/1")[0], 404)
            self.assertEqual(get("/api/demo-replay/frame/../manifest.json")[0], 404)
            self.assertEqual(get("/replay/manifest.json")[0], 404)
            self.assertEqual(get("/api/demo-replay", {"Origin": "https://example.invalid"})[0], 403)
        finally:
            server.shutdown()
            server.server_close()
            worker.join(timeout=3)

