"""Local V7 cache and progress invariants. Inference tests run separately against the SDK."""
import base64
import json
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from demo.contracts import ContractError, decode_image, validate_image_bytes
from demo.pc_inspection import Inspections
from demo.pc_metrics import SDKMeter


class Boundaries(unittest.TestCase):
    def test_png_validators_agree(self):
        png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+dG2QAAAAASUVORK5CYII=")
        self.assertEqual(validate_image_bytes(png), decode_image(base64.b64encode(png).decode()))
        with self.assertRaises(ContractError):
            validate_image_bytes(b"wrong image")

    def test_finer_progress_and_phase_precedence(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)/"job"
            analysis = folder/"run/analysis"
            analysis.mkdir(parents=True)
            service = Inspections(None, None, root=Path(tmp))
            service.active = dict(id="job", total=60, phase="loading", started=time.monotonic())
            def update(n, phase):
                (folder/"live.json").write_text(json.dumps(dict(processed=n, phase=phase)))
                return service.status("job")
            self.assertEqual(update(0,"warmup")["phase"],"warmup")
            (analysis/"progress.json").write_text('{"frame":0}')
            self.assertEqual(update(30,"processing")["processed"],30)
            self.assertEqual(update(60,"processing")["phase"],"grouping")
            service.active["phase"]="indexing"
            self.assertEqual(update(60,"processing")["phase"],"indexing")

    def test_no_invented_gpu_rate(self):
        meter = SDKMeter(None, lambda *_: None)
        meter.calls["sdk"] = 1
        self.assertNotIn("network_fps", meter.metrics())
        meter.cpu = True
        meter.calls["inference"] = 1
        meter.times.update(inference=250, sdk=300, preprocess=10, record=2)
        self.assertEqual(meter.metrics()["network_fps"],4)
        self.assertEqual(meter.metrics()["post_total_ms"],42)

    def test_progress_notifications_do_not_abort_inference(self):
        meter = SDKMeter(None, lambda *_: (_ for _ in ()).throw(OSError("busy")))
        meter.phase("weights")

    def test_original_revision_only_and_no_cross_day_reuse(self):
        import threading
        class NoWorker:
            def __init__(self, **kwargs):
                pass
            def start(self):
                pass
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            previous = root/"first"
            (previous/"run/exports/r0000").mkdir(parents=True)
            (previous/"run/exports/r0000/result.json").write_text("{}")
            (previous/"ready.json").write_text('{"frames":[1]}')
            for ext in ("png","json"):
                (previous/("1."+ext)).write_bytes(b"test")
            journal=previous/"run/journal.json"
            adapter = SimpleNamespace(session=SimpleNamespace(release={"sha256":"weights"}),device="cpu",
                engine="auto",sdk=SimpleNamespace(engine=SimpleNamespace(sha=lambda path:"clip")))
            for rev,day,hit in [(0,None,True),(1,None,False),(0,"2026-01-07",False)]:
                journal.write_text(json.dumps({"rev":rev}))
                svc = Inspections(adapter, threading.Lock(), root)
                svc.cached[("clip","weights","cpu","auto",None,True)]="first"
                with patch("demo.pc_inspection.video_info",return_value=60), patch("demo.pc_inspection.threading.Thread",NoWorker):
                    response = svc.start(None,0,synthetic=True,day=day)
                self.assertIs(response["cache_hit"],hit)
                self.assertEqual(response["id"]=="first",hit)
                if svc.lock.locked():
                    svc.lock.release()
