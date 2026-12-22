import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from demo.media_reference import verified_video_metadata, V001_REFERENCE


class TestVerifiedVideoMetadata(unittest.TestCase):
    def test_exact_bytes_require_full_scan(self):
        with tempfile.TemporaryDirectory() as directory:
            video = Path(directory) / "sample.mp4"
            reference = Path(directory) / "metadata.json"
            original = b"verified sample bytes"
            video.write_bytes(original)
            sha = hashlib.sha256(original).hexdigest()
            metadata = {"source_copy_hash_verified": True, "source_bytes": len(original),
                        "source_video_sha256": sha, "source_frame_count": 1499, "scan_frame_count": 1499,
                        "source_fps": 30, "source_duration_seconds": 49.9667}
            reference.write_text(json.dumps(metadata), encoding="utf-8")
            self.assertEqual(verified_video_metadata(video, reference)["total_frames"], 1499)
            video.write_bytes(b"X" + original[1:])  # same length is not a source identity check
            self.assertEqual(verified_video_metadata(video, reference), {})
            video.write_bytes(original)
            metadata["scan_frame_count"] = 1498
            reference.write_text(json.dumps(metadata), encoding="utf-8")
            self.assertEqual(verified_video_metadata(video, reference), {})

    def test_existing_verified_reference_when_project_material_present(self):
        root = Path(__file__).resolve().parents[2]
        video = root / "data/raw_video/V001_enterprise_strawberry.mp4"
        reference = root / V001_REFERENCE
        if not video.is_file() or not reference.is_file():
            self.skipTest("project video evidence not available")
        verified = verified_video_metadata(video, reference)
        self.assertEqual(verified["total_frames"], 1499)
        self.assertEqual(verified["source_fps"], 30)
        self.assertNotIn("source_original_path", verified)


if __name__ == "__main__":
    unittest.main()
