"""Independent loopback HTTP checks, including browser video byte ranges."""
import base64
import csv
import http.client
import io
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from demo import app
from demo.adapters.unconfigured import UnconfiguredAdapter
from demo.rtsp_bridge import validate_rtsp_url, _HEADER, _DIMENSIONS
from demo.tests.test_contracts import context, png_bytes


class QuietHandler(app.Handler):
    def log_message(self, *args):
        pass


class HTTPTests(unittest.TestCase):
    def setUp(self):
        self.server = app.DemoServer(("127.0.0.1", 0), UnconfiguredAdapter(), [])
        self.server.RequestHandlerClass = QuietHandler
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)

    def request(self, method="GET", path="/api/status", body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        try:
            connection.request(method, path, body, headers or {})
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def infer(self, **values):
        data = {"image_base64": base64.b64encode(png_bytes()).decode(), "context": context()}
        data.update(values)
        return self.request("POST", "/api/infer", json.dumps(data), {"Content-Type": "application/json"})

    def test_standalone_status_and_unavailable_inference(self):
        status, headers, body = self.request()
        self.assertEqual(status, 200)
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
        self.assertFalse(json.loads(body)["adapter"]["ready"])
        status, _, body = self.infer()
        self.assertEqual(status, 200)
        result = json.loads(body)
        self.assertEqual(result["status"], "unavailable")
        self.assertEqual(result["objects"], [])
        self.assertEqual(result["context"]["coordinate_space"], "browser_decoded_frame")

    def test_bad_input_is_400_and_adapter_failure_never_fakes_results(self):
        status, _, body = self.infer(image_base64="bad")
        self.assertEqual(status, 400)
        self.assertIn("error", json.loads(body))
        with patch.object(self.server.adapter, "predict", side_effect=RuntimeError("missing CUDA")):
            status, _, body = self.infer()
        self.assertEqual(status, 422)
        self.assertIn("missing CUDA", json.loads(body)["error"])
        self.assertNotIn("objects", json.loads(body))

    def test_contract_violations_are_422(self):
        invalid = {"status": "ok", "objects": [{"id": "fake", "label": "strawberry"}]}
        with patch.object(self.server.adapter, "predict", return_value=invalid):
            status, _, body = self.infer()
        self.assertEqual(status, 422)
        self.assertIn("约定", json.loads(body)["error"])

    def test_parallel_inference_gets_actionable_busy_response(self):
        self.server.inference_lock.acquire()
        try:
            status, _, body = self.infer()
        finally:
            self.server.inference_lock.release()
        self.assertEqual(status, 409)
        self.assertIn("error", json.loads(body))

    def test_cross_origin_and_unrecognized_host_cannot_call_service(self):
        for headers in ({"Host": f"example.invalid:{self.port}"}, {"Origin": "https://example.invalid"}):
            for path in ("/api/status", "/api/measurement-reference", "/api/rtsp/status", "/api/rtsp/frame"):
                with self.subTest(headers=headers, path=path):
                    status, _, body = self.request(headers=headers, path=path)
                    self.assertEqual(status, 403)
                    self.assertIn("error", json.loads(body))
            status, _, _ = self.request("POST", "/api/rtsp/connect", b'{"url":"rtsp://host/stream"}',
                                        {"Content-Type": "application/json", **headers})
            self.assertEqual(status, 403)

    def test_routes_do_not_expose_workspace_or_credentials(self):
        for path in ("/app.py", "/contracts.py", "/team_access/team_members.json",
                     "/samples/../team_access/team_members.json", "/%2e%2e/team_access/team_members.json",
                     "/samples/unknown", "/vendor/strawberry_seg_v1/weights/best.pt",
                     "/outputs/association/%E5%AE%9E%E6%B5%8B%E6%95%B4%E7%90%86.csv",
                     "/api/measurement-reference/other.csv"):
            with self.subTest(path=path):
                status, _, body = self.request(path=path)
                self.assertEqual(status, 404)
                self.assertIn("error", json.loads(body))

    def test_greenhouse_decorative_assets(self):
        for path in ("/assets/greenhouse-paper.jpg", "/assets/greenhouse-strawberries.jpg"):
            with self.subTest(path=path):
                status, headers, body = self.request(path=path)
                self.assertEqual(status, 200)
                self.assertEqual(headers["Content-Type"], "image/jpeg")
                self.assertTrue(body.startswith(b"\xff\xd8\xff"))
        for asset in ("greenhouse-day-v2.jpg", "greenhouse-night.jpg"):
            if not (app.WEB / "assets" / asset).exists():
                continue  # optional generated theme assets in working copies
            with self.subTest(theme=asset):
                status, headers, body = self.request(path="/assets/" + asset)
                self.assertEqual(status, 200)
                self.assertEqual(headers["Content-Type"], "image/jpeg")
                self.assertTrue(body.startswith(b"\xff\xd8\xff"))

    def test_rtsp_explicit_idle_and_validation_without_network(self):
        status, _, body = self.request(path="/api/rtsp/status")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["status"], "idle")
        self.assertEqual(self.request(path="/api/rtsp/frame")[0], 409)
        self.assertEqual(self.request(path="/api/rtsp/connect")[0], 404)
        self.assertEqual(self.request("POST", "/api/rtsp/connect", b"{}", {"Content-Type": "application/json"})[0], 400)
        for value in ("file:///private/secret", "http://host/secret", "rtsp:/missing", "rtsp://host:99999/stream",
                      "rtsp://host:554/a\nsecret", "rtsp://host/a b", "rtsp://host/a#", None, 0, "rtsp://host/" + "a" * 4100):
            with self.subTest(invalid=value if not isinstance(value, str) or len(value) < 100 else "oversize"):
                status, _, response = self.request("POST", "/api/rtsp/connect", json.dumps({"url": value}),
                                                  {"Content-Type": "application/json"})
                self.assertEqual(status, 400)
                self.assertNotIn("secret", response.decode("utf-8"))
        self.assertEqual(validate_rtsp_url("rtsp://user:pw@example.invalid:554/path"), "rtsp://user:pw@example.invalid:554/path")
        self.assertEqual(validate_rtsp_url("rtsps://[::1]/stream"), "rtsps://[::1]/stream")
        self.assertEqual(self.request("POST", "/api/rtsp/connect", b"x" * 16001, {"Content-Type": "application/json"})[0], 413)

    def test_rtsp_unavailable_worker_does_not_disclose_credentials(self):
        with patch("demo.rtsp_bridge.subprocess.Popen", side_effect=OSError("fixture-password")):
            status, _, body = self.request("POST", "/api/rtsp/connect",
                                           json.dumps({"url": "rtsp://user:fixture-password@example.invalid/stream"}),
                                           {"Content-Type": "application/json"})
        self.assertEqual(status, 202)
        self.assertEqual(json.loads(body)["status"], "unavailable")
        self.assertNotIn("fixture-password", body.decode("utf-8"))

    def test_rtsp_mock_worker_frame_and_disconnect(self):
        # The decoder process/pipe is mocked; the test never opens a camera.
        url = "rtsp://fixture-user:fixture-password@example.invalid/stream"
        jpeg = b"\xff\xd8\xffmock-jpeg-fixture\xff\xd9"
        payload = _DIMENSIONS.pack(640, 360) + jpeg
        packet = _HEADER.pack(b"F", len(payload)) + payload
        stopped = threading.Event()

        class FixtureInput(io.BytesIO):
            def close(self):
                # Keep the test-only bytes inspectable after simulated closure.
                pass

        class FixtureOutput:
            def __init__(self):
                self.data = io.BytesIO(packet)

            def read(self, count):
                data = self.data.read(count)
                if not data:
                    stopped.wait(2)
                return data

            def close(self):
                pass

        class FixtureProcess:
            def __init__(self):
                self.stdin = FixtureInput()
                self.stdout = FixtureOutput()

            def poll(self):
                return 0 if stopped.is_set() else None

            def terminate(self):
                stopped.set()

            def wait(self, timeout=None):
                return 0

        fixture = FixtureProcess()
        with patch("demo.rtsp_bridge.subprocess.Popen", return_value=fixture) as spawn:
            status, _, body = self.request("POST", "/api/rtsp/connect", json.dumps({"url": url}),
                                           {"Content-Type": "application/json"})
            self.assertEqual(status, 202)
            self.assertNotIn("fixture-password", body.decode("utf-8"))
            self.assertEqual(fixture.stdin.getvalue(), url.encode() + b"\n")
            self.assertNotIn(url, " ".join(spawn.call_args.args[0]))
            for _ in range(100):
                data = json.loads(self.request(path="/api/rtsp/status")[2])
                if data["status"] == "streaming":
                    break
                time.sleep(0.01)
            self.assertEqual(data["status"], "streaming")
            self.assertEqual((data["width"], data["height"], data["frame_seq"]), (640, 360, 1))
            self.assertEqual(set(data), {"status", "message", "width", "height", "frame_seq"})
            status, headers, body = self.request(path="/api/rtsp/frame")
            self.assertEqual((status, body), (200, jpeg))
            self.assertEqual(headers["Content-Type"], "image/jpeg")
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertEqual(headers["X-Frame-Sequence"], "1")
            self.assertEqual(headers["X-Frame-Width"], "640")
            self.assertEqual(headers["X-Frame-Height"], "360")
            status, _, body = self.request("POST", "/api/rtsp/disconnect", b"{}", {"Content-Type": "application/json"})
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body)["status"], "disconnected")
            self.assertTrue(stopped.is_set())
            self.assertEqual(self.request(path="/api/rtsp/frame")[0], 409)

    def test_measurement_reference_actual_project_rows_when_present(self):
        if not app.MEASUREMENT_REFERENCE_PATH.is_file():
            self.skipTest("actual local enterprise measurement table not present")
        source_bytes = app.MEASUREMENT_REFERENCE_PATH.read_bytes()
        status, headers, body = self.request(path="/api/measurement-reference")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        result = json.loads(body)
        self.assertTrue(result["available"])
        self.assertEqual(result["source"], "outputs/association/实测整理.csv")
        self.assertEqual(result["summary"], {"count": 11, "with_marker_candidate": 7,
                                              "position_only": 4, "confirmed_links": 0})
        self.assertEqual(len(result["records"]), 11)
        self.assertEqual(result["records"][0]["weight_g"], 18.5)
        self.assertEqual(result["records"][0]["dimension_1_cm"], 3.62)
        self.assertIsNone(result["records"][2]["sugar_value"])
        self.assertEqual(result["records"][2]["sugar_note"], "青果")
        self.assertTrue(all(row["review_status"] == "待核对" for row in result["records"]))
        self.assertTrue(any("不是模型推理" in note for note in result["notes"]))
        projected_fields = {"measurement_id", "measured_at", "dimension_1_cm", "dimension_2_cm",
                            "weight_g", "sugar_value", "sugar_note", "has_marker_candidate", "review_status"}
        self.assertTrue(all(set(row) == projected_fields for row in result["records"]))
        self.assertEqual(app.MEASUREMENT_REFERENCE_PATH.read_bytes(), source_bytes)
        # A query cannot choose a different source, and the raw CSV is not a route.
        status, _, query_body = self.request(path="/api/measurement-reference?file=../../team_access/team_members.json")
        self.assertEqual(status, 200)
        self.assertEqual(query_body, body)
        self.assertEqual(self.request("POST", "/api/measurement-reference")[0], 404)

    def test_measurement_reference_missing_and_invalid_never_report_zero(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "reference.csv"
            with patch.object(app, "MEASUREMENT_REFERENCE_PATH", path):
                for invalid_bytes in (None, b"wrong,schema\n1,2\n", b"\xff\xfe"):
                    if invalid_bytes is not None:
                        path.write_bytes(invalid_bytes)
                    status, _, body = self.request(path="/api/measurement-reference")
                    result = json.loads(body)
                    self.assertEqual(status, 200)
                    self.assertFalse(result["available"])
                    self.assertEqual(result["records"], [])
                    self.assertEqual(result["summary"], {"count": None, "with_marker_candidate": None,
                                                          "position_only": None, "confirmed_links": None})
                    self.assertNotIn(str(path), body.decode("utf-8"))

    def test_measurement_reference_validation_and_reviewed_identity_evidence(self):
        fieldnames = ["measurement_id", "source_label", "aruco_key", "measured_at", "dimension_1_cm",
                      "dimension_2_cm", "weight_g", "sugar_value", "sugar_note", "fruit_id", "plant_id",
                      "review_status", "reviewer", "source_ref"]
        def write_fixture(path, rows):
            with path.open("w", encoding="utf-8-sig", newline="") as output:
                writer = csv.DictWriter(output, fieldnames=fieldnames)
                writer.writeheader()
                writer.writerows(rows)
        row = {"measurement_id": "fixture-1", "source_label": "1", "aruco_key": "DICT_4X4_50:1",
               "measured_at": "2026-12-08T15:00:00", "dimension_1_cm": "3.62", "dimension_2_cm": "4.25",
               "weight_g": "18.5", "sugar_value": "", "sugar_note": "青果", "fruit_id": "fixture-fruit",
               "plant_id": "fixture-plant", "review_status": "待核对", "reviewer": "fixture-reviewer",
               "source_ref": "private-source-value"}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "reference.csv"
            with patch.object(app, "MEASUREMENT_REFERENCE_PATH", path):
                rows = [row, dict(row, measurement_id="fixture-2", review_status="已确认", fruit_id="unknown"),
                        dict(row, measurement_id="fixture-3", review_status="已确认", reviewer=""),
                        dict(row, measurement_id="fixture-4", review_status="已确认"),
                        dict(row, measurement_id="fixture-5", source_label="2号位", aruco_key="", weight_g="")]
                write_fixture(path, rows)
                _, _, body = self.request(path="/api/measurement-reference")
                result = json.loads(body)
                self.assertTrue(result["available"])
                self.assertEqual(result["summary"], {"count": 5, "with_marker_candidate": 4,
                                                      "position_only": 1, "confirmed_links": 1})
                self.assertIsNone(result["records"][-1]["weight_g"])
                self.assertNotIn("fixture-reviewer", body.decode("utf-8"))
                self.assertNotIn("private-source-value", body.decode("utf-8"))
                for bad_value in ("NaN", "Infinity", "1e999", "-0.1", "1,2", "1_000", "bad"):
                    with self.subTest(number=bad_value):
                        write_fixture(path, [dict(row, weight_g=bad_value)])
                        _, _, body = self.request(path="/api/measurement-reference")
                        self.assertFalse(json.loads(body)["available"])
                write_fixture(path, [row, row])
                _, _, body = self.request(path="/api/measurement-reference")
                self.assertFalse(json.loads(body)["available"])

    def test_range_suffix_open_ended_head_and_unsatisfiable(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "clip.mp4"
            path.write_bytes(b"0123456789")
            with patch.dict(app.SAMPLE_PATHS, {"test-video": (path, "test clip", "video")}):
                for value, expected, content_range in (
                    ("bytes=2-5", b"2345", "bytes 2-5/10"),
                    ("bytes=7-", b"789", "bytes 7-9/10"),
                    ("bytes=-3", b"789", "bytes 7-9/10"),
                    ("bytes=0-99", b"0123456789", "bytes 0-9/10"),
                ):
                    with self.subTest(range=value):
                        status, headers, body = self.request(path="/samples/test-video", headers={"Range": value})
                        self.assertEqual((status, body), (206, expected))
                        self.assertEqual(headers["Content-Range"], content_range)
                status, headers, body = self.request("HEAD", "/samples/test-video", headers={"Range": "bytes=2-5"})
                self.assertEqual((status, body), (206, b""))
                self.assertEqual(headers["Content-Length"], "4")
                for value in ("bytes=11-", "bytes=-0", "bytes=4-2", "bytes=0-1,4-5"):
                    with self.subTest(range=value):
                        status, headers, body = self.request(path="/samples/test-video", headers={"Range": value})
                        self.assertEqual((status, body), (416, b""))
                        self.assertEqual(headers["Content-Range"], "bytes */10")


if __name__ == "__main__":
    unittest.main()
