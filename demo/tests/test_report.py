"""One-frame report tests use isolated fixture data, never a demo replay."""
import io
import unittest

from demo.report import ReportUnavailable, build_report, summarize_report


def fixture(detection=True, maturity=True, objects=None):
    return {
        "schema_version": 1, "run_mode": "real", "exported_at": "2026-12-13T11:00:00Z",
        "source": {"name": "测试帧"}, "completed_frames": 1, "error_count": 0,
        "frame": {"status": "ok", "context": {"frame_index": 0, "source_name": "测试帧", "timestamp_s": 5},
                  "adapter": {"name": "测试适配器", "version": "fixture", "capabilities": {"detection": detection, "maturity": maturity, "markers": True}},
                  "objects": objects or [], "marker_count": 1},
        "reviews": [{"frame_index": 0, "frame_status": "needs_review", "missed_detection_notes": "待核对", "object_reviews": []}]
    }


class TestReport(unittest.TestCase):
    def test_missing_vs_real_zero(self):
        missing = summarize_report(fixture(False, False))
        zero = summarize_report(fixture())
        self.assertIsNone(missing["count"])
        self.assertIsNone(missing["stages"]["ripe"])
        self.assertEqual(missing["markers"], 1)
        self.assertEqual(zero["count"], 0)
        self.assertEqual(zero["stages"]["ripe"], 0)

    def test_category_totals_are_from_instances(self):
        summary = summarize_report(fixture(objects=[{"maturity": {"label": "ripe"}}, {"maturity": {"label": "immature"}}, {}, {"maturity": {"label": "semi_ripe"}}]))
        self.assertEqual(summary["count"], 4)
        self.assertEqual(summary["stages"], {"immature": 1, "semi_ripe": 1, "ripe": 1, "other": 1})

    def test_invalid_mode_is_not_a_report(self):
        record = fixture()
        record["run_mode"] = "fake"
        with self.assertRaises(ValueError):
            summarize_report(record)

    def test_pdf_one_page_when_optional_engine_present(self):
        try:
            from pypdf import PdfReader
        except ImportError:
            self.skipTest("pypdf is optional")
        try:
            output = build_report(fixture(False, False))
        except ReportUnavailable:
            self.skipTest("reportlab is optional")
        reader = PdfReader(io.BytesIO(output))
        self.assertEqual(len(reader.pages), 1)
        self.assertIn("草莓植物工厂", reader.pages[0].extract_text())
        self.assertIn("码牌候选", reader.pages[0].extract_text())


if __name__ == "__main__":
    unittest.main()
