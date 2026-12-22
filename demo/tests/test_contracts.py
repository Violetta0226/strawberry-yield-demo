"""Guard the distinction between unsupported outputs and real predictions."""
import base64
import struct
import unittest
import zlib

from demo.adapters.unconfigured import UnconfiguredAdapter
from demo.contracts import (CAPABILITIES, ContractError, decode_image, metadata,
                            validate_context, validate_result)


def png_bytes(width=8, height=4):
    """A complete, small RGB PNG made without optional image dependencies."""
    def chunk(kind, value):
        return (struct.pack(">I", len(value)) + kind + value
                + struct.pack(">I", zlib.crc32(kind + value) & 0xffffffff))
    rows = (b"\0" + bytes([30, 90, 50]) * width) * height
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def context(width=8, height=4):
    return {"source_name": "sample.png", "source_kind": "image", "width": width,
            "height": height, "frame_index": 0, "timestamp_s": None}


def info(**capabilities):
    return metadata({"name": "test adapter", "capabilities": capabilities})


def object_result(**values):
    obj = {"id": "L0", "label": "strawberry", "confidence": .9}
    obj.update(values)
    return {"status": "ok", "objects": [obj]}


class ContractTests(unittest.TestCase):
    def test_unconfigured_is_unavailable_not_zero_detections(self):
        adapter = UnconfiguredAdapter()
        value = validate_result(adapter.predict(png_bytes(), context()),
                                metadata(adapter.metadata), context())
        self.assertEqual(value["status"], "unavailable")
        self.assertEqual(value["objects"], [])
        self.assertTrue(value["warnings"])
        self.assertFalse(any(metadata(adapter.metadata)["capabilities"].values()))

    def test_actual_empty_detection_is_distinct_from_unavailable(self):
        value = validate_result({"status": "ok", "objects": []},
                                info(detection=True), context())
        self.assertEqual(value["status"], "ok")
        with self.assertRaises(ContractError):
            validate_result({"status": "unavailable", "objects": [{"id": "fake"}]},
                            info(detection=True), context())

    def test_no_maturity_or_physical_measurements_without_capability(self):
        for payload in (object_result(maturity={"label": "ripe", "confidence": .8}),
                        object_result(measurements=[{"name": "size", "value": 4,
                            "unit": "cm", "method": "guess", "calibration_reference": "none"}])):
            with self.subTest(payload=payload), self.assertRaises(ContractError):
                validate_result(payload, info(detection=True), context())

    def test_physical_measurement_requires_provenance(self):
        with self.assertRaises(ContractError):
            validate_result(object_result(measurements=[{"name": "size", "value": 4,
                "unit": "cm", "method": "estimate"}]),
                info(physical_size=True), context())

    def test_pixel_measurement_preserves_explicit_units(self):
        value = validate_result(object_result(measurements=[{"name": "mask_area", "value": 12,
            "unit": "px²", "method": "mask_pixel_count"}]), info(pixel_size=True), context())
        measurement = value["objects"][0]["measurements"][0]
        self.assertEqual((measurement["value"], measurement["unit"]), (12, "px²"))
        self.assertIsNone(measurement["calibration_reference"])

    def test_mask_stays_in_roi_and_must_match_encoded_dimensions(self):
        mask = {"roi": [2, 1, 6, 3], "png_base64": base64.b64encode(png_bytes(4, 2)).decode()}
        value = validate_result(object_result(mask=mask), info(segmentation=True), context())
        self.assertEqual(value["objects"][0]["mask"]["roi"], [2, 1, 6, 3])
        for roi in ([2, 1, 7, 3], [2, 1, 9, 3]):
            with self.subTest(roi=roi), self.assertRaises(ContractError):
                validate_result(object_result(mask={**mask, "roi": roi}),
                                info(segmentation=True), context())

    def test_rejects_duplicate_ids_nonfinite_scores_and_invalid_boxes(self):
        payloads = [
            {"status": "ok", "objects": [{"id": "same", "label": "strawberry"}] * 2},
            object_result(confidence=float("nan")),
            object_result(bbox_xyxy=[5, 0, 2, 3]),
            object_result(bbox_xyxy=[0, 0, 9, 4]),
        ]
        for payload in payloads:
            with self.subTest(payload=payload), self.assertRaises(ContractError):
                validate_result(payload, info(detection=True), context())

    def test_markers_cannot_be_reported_as_verified_or_fruit(self):
        marker = {"dictionary": "DICT_4X4_50", "marker_id_candidate": 1,
                  "corners": [[1, 1], [2, 1], [2, 2], [1, 2]], "status": "decoded_unverified"}
        value = validate_result({"status": "ok", "markers": [marker]}, info(markers=True), context())
        self.assertEqual(value["objects"], [])
        self.assertEqual(value["markers"][0]["status"], "decoded_unverified")
        with self.assertRaises(ContractError):
            validate_result({"status": "ok", "markers": [{**marker, "status": "verified"}]},
                            info(markers=True), context())

    def test_browser_context_preserves_sampling_uncertainty(self):
        value = validate_context({**context(), "source_kind": "video", "frame_index": 2,
                                  "timestamp_s": 5.0}, 8, 4)
        self.assertEqual(value["frame_index_kind"], "sample_ordinal")
        self.assertEqual(value["timestamp_kind"], "browser_seek_target")
        self.assertNotIn("source_frame_index", value)
        for bad in ({"frame_index": 60}, {"timestamp_s": float("inf")}, {"width": 7}):
            with self.subTest(bad=bad), self.assertRaises(ContractError):
                validate_context({**context(), **bad}, 8, 4)

    def test_image_header_and_pixel_limit(self):
        self.assertEqual(decode_image(base64.b64encode(png_bytes()).decode())[1:], (8, 4))
        # These checks intentionally inspect headers; inference adapters perform full decode.
        for value in ("!not-base64", base64.b64encode(b"not an image").decode(),
                      base64.b64encode(png_bytes(0, 1)).decode()):
            with self.subTest(value=value[:25]), self.assertRaises(ContractError):
                decode_image(value)


if __name__ == "__main__":
    unittest.main()
