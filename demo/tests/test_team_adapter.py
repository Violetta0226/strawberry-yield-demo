"""Verify the team adapter contract without importing PyTorch or loading weights.

Inference results below are controlled test fixtures, never model predictions.
The pixel-mapping tests are skipped if optional NumPy/OpenCV are unavailable.
"""
import base64
import builtins
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from demo.adapters import team_yolo
from demo.contracts import metadata, validate_context, validate_result

try:
    import numpy as np
    import cv2
    OPTIONAL_ERROR = None
except ImportError as exc:
    np = cv2 = None
    OPTIONAL_ERROR = str(exc)


class LazyTeamAdapterTests(unittest.TestCase):
    def test_construction_declares_cuda_and_does_not_import_model_dependencies(self):
        original_import = builtins.__import__
        forbidden = {"torch", "ultralytics", "av", "scipy", "cv2", "numpy"}

        def guarded_import(name, *args, **kwargs):
            if name.split(".", 1)[0] in forbidden:
                raise AssertionError(f"Construction must not import {name}")
            return original_import(name, *args, **kwargs)

        with patch("builtins.__import__", side_effect=guarded_import):
            adapter = team_yolo.create_adapter({})
        self.assertIsNone(adapter._model)
        self.assertFalse(adapter.metadata["ready"])
        self.assertIn("CUDA/FP16", adapter.metadata["readiness_note"])
        self.assertEqual(adapter.metadata["profile"], "neutral")
        self.assertFalse(adapter.metadata["capabilities"]["physical_size"])
        for device in ("cpu", -1, True):
            with self.subTest(device=device), self.assertRaisesRegex(ValueError, "CPU"):
                team_yolo.create_adapter({"device": device})


@unittest.skipIf(OPTIONAL_ERROR is not None, f"Optional NumPy/OpenCV unavailable: {OPTIONAL_ERROR}")
class TeamAdapterMappingTests(unittest.TestCase):
    def setUp(self):
        self.adapter = team_yolo.create_adapter({})
        self.mask = np.ones((5, 5), dtype=bool)
        self.mask[1:4, 1:4] = False  # Enclosed hole must survive the ROI PNG.
        self.instances = []
        for identifier, label, score in (("L0", "immature", .9),
                                          ("M0", "semi_ripe", .25),
                                          ("R0", "ripe", .6),
                                          ("L1", "ripe", .249)):
            self.instances.append({"id": identifier, "label": label, "conf": score,
                "visible": score >= .25, "box": [3.25, 2.5, 8.0, 7.0],
                "roi": [3, 2, 8, 7], "mask": self.mask.copy()})
        self.calls = []

        def controlled_prediction(image, index, timestamp):
            self.calls.append((image.shape, index, timestamp))
            return {"instances": self.instances}

        # Inject the already-reviewed model boundary rather than load a checkpoint.
        self.adapter._model = SimpleNamespace(predict_frame=controlled_prediction)
        self.adapter._cv2, self.adapter._np = cv2, np
        self.adapter._settings = {"white_balance": {"segments": []},
                                  "retain_conf": .10, "display_conf": .25}
        self.image = cv2.imencode(".png", np.zeros((12, 20, 3), np.uint8))[1].tobytes()
        self.context = validate_context({"source_name": "fixture.png", "source_kind": "image",
            "width": 20, "height": 12, "frame_index": 7, "timestamp_s": None}, 20, 12)

    def normalized_result(self):
        return validate_result(self.adapter.predict(self.image, self.context),
                               metadata(self.adapter.metadata), self.context)

    def test_three_maturity_classes_display_boundary_and_real_contract(self):
        result = self.normalized_result()
        self.assertEqual(result["status"], "ok")
        self.assertEqual(len(result["objects"]), 3)  # .25 kept; .249 hidden.
        self.assertEqual(result["markers"], [])
        for actual, expected in zip(result["objects"], self.instances[:3]):
            with self.subTest(label=expected["label"]):
                self.assertEqual(actual["label"], "strawberry")
                self.assertEqual(actual["id"], expected["id"])
                self.assertEqual(actual["bbox_xyxy"], expected["box"])
                self.assertEqual(actual["maturity"], {"label": expected["label"],
                                                       "confidence": expected["conf"]})
                self.assertEqual(actual["confidence"], actual["maturity"]["confidence"])
        self.assertTrue(any("1 个" in warning and "0.25" in warning
                            for warning in result["warnings"]))
        self.assertTrue(any("不是独立" in warning for warning in result["warnings"]))

    def test_lossless_roi_mask_preserves_hole_and_explicit_pixel_area(self):
        obj = self.normalized_result()["objects"][0]
        self.assertIsNone(obj["polygon"])
        self.assertEqual(obj["mask"]["roi"], [3, 2, 8, 7])
        png = base64.b64decode(obj["mask"]["png_base64"], validate=True)
        rgba = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_UNCHANGED)
        self.assertEqual(rgba.shape, (5, 5, 4))
        np.testing.assert_array_equal(rgba[:, :, 3] == 255, self.mask)
        self.assertFalse(rgba[2, 2, 3])
        self.assertEqual(obj["measurements"], [{"name": "mask_area", "value": 16,
            "unit": "px²", "method": "mask_pixel_count", "calibration_reference": None}])

    def test_sampling_ordinal_cannot_supply_segmented_white_balance_index(self):
        self.adapter.predict(self.image, self.context)
        self.assertEqual(self.calls[-1][1], 0)  # Sample ordinal 7 is not a source frame.
        self.adapter._settings["white_balance"]["segments"] = [
            {"start_frame": 0, "end_frame": 100, "gain_rgb": [1, 1, 1]}]
        with self.assertRaisesRegex(ValueError, "source_frame_index"):
            self.adapter.predict(self.image, self.context)
        self.assertEqual(len(self.calls), 1)
        exact = {**self.context, "source_frame_index": 42}
        self.adapter.predict(self.image, exact)
        self.assertEqual(self.calls[-1][1], 42)

    def test_dimensions_and_landscape_constraint_prevent_coordinate_mismatch(self):
        with self.assertRaisesRegex(ValueError, "不一致"):
            self.adapter.predict(self.image, {**self.context, "width": 19})
        square = cv2.imencode(".png", np.zeros((12, 12, 3), np.uint8))[1].tobytes()
        with self.assertRaisesRegex(ValueError, "H < W < 2H"):
            self.adapter.predict(square, {**self.context, "width": 12})
        self.assertEqual(self.calls, [])

    def test_cuda_unavailable_rejects_before_team_module_or_checkpoint_loading(self):
        adapter = team_yolo.create_adapter({})
        fake_torch = SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: False))
        # Module injection makes import statements resolve to test doubles; this
        # does not import PyTorch and cannot invoke its checkpoint loader.
        modules = {"torch": fake_torch, "cv2": cv2, "numpy": np,
                   "yaml": SimpleNamespace(safe_load=lambda value: {})}
        with patch.dict(sys.modules, modules), patch.object(team_yolo, "_load_team_module") as load:
            with self.assertRaisesRegex(RuntimeError, "CUDA.*不能改为 CPU"):
                adapter._load()
            load.assert_not_called()
        self.assertIsNone(adapter._model)
        self.assertFalse(adapter.metadata["ready"])


if __name__ == "__main__":
    unittest.main()
