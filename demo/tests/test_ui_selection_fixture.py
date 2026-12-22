import unittest

from demo.tests.ui_selection_fixture import GeometryFixtureAdapter
from demo.contracts import metadata, validate_result


class TestSelectionFixtureIsolation(unittest.TestCase):
    def test_fixture_never_answers_enterprise_video(self):
        adapter = GeometryFixtureAdapter()
        result = adapter.predict(b"", {"source_name": "V001_enterprise_strawberry.mp4", "width": 640, "height": 360})
        self.assertEqual(result["status"], "unavailable")
        self.assertEqual(result["objects"], [])
        self.assertNotIn("model_sha256", adapter.metadata)

    def test_explicit_geometry_fixture_has_valid_contract(self):
        adapter = GeometryFixtureAdapter()
        ctx = {"source_name": "ui-selection-test.png", "width": 640, "height": 360, "frame_index": 0}
        result = validate_result(adapter.predict(b"", ctx), metadata(adapter.metadata), ctx)
        self.assertEqual([obj["id"] for obj in result["objects"]], ["fixture-A", "fixture-B"])
        self.assertTrue(any("TEST ONLY" in warning for warning in result["warnings"]))


if __name__ == "__main__":
    unittest.main()
