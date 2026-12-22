"""Verified metadata for the built-in enterprise video, never a timing guess."""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path


V001_REFERENCE = Path("outputs/video_analysis/V001_1fps_214a9f0ccb/metadata.json")


def verified_video_metadata(video: Path, reference: Path) -> dict:
    """Return only non-sensitive source metadata after checking exact file identity.

    The existing offline pipeline recorded the original decoded frame count and
    independently scanned all frames. An unrelated or replaced file must not
    silently inherit these values, even if it has the same filename or size.
    """
    try:
        if reference.stat().st_size > 64 * 1024:
            return {}
        data = json.loads(reference.read_text(encoding="utf-8"))
        frame_count = data.get("source_frame_count")
        fps = data.get("source_fps")
        duration = data.get("source_duration_seconds")
        source_bytes = data.get("source_bytes")
        sha = data.get("source_video_sha256")
        if not (type(frame_count) is int and frame_count > 0 and data.get("scan_frame_count") == frame_count
                and data.get("source_copy_hash_verified") is True
                and type(source_bytes) is int and source_bytes > 0 and video.stat().st_size == source_bytes
                and isinstance(sha, str) and len(sha) == 64 and all(ch in "0123456789abcdef" for ch in sha)
                and not isinstance(fps, bool) and isinstance(fps, (int, float)) and math.isfinite(fps) and fps > 0
                and not isinstance(duration, bool) and isinstance(duration, (int, float)) and math.isfinite(duration) and duration > 0):
            return {}
        with video.open("rb") as handle:
            actual_sha = hashlib.file_digest(handle, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else None
            if actual_sha is None:  # Python 3.10 compatibility
                digest = hashlib.sha256()
                for block in iter(lambda: handle.read(1024 * 1024), b""):
                    digest.update(block)
                actual_sha = digest.hexdigest()
        if actual_sha != sha:
            return {}
        return {"total_frames": frame_count, "source_fps": fps, "source_duration_s": duration,
                "source_bytes": source_bytes, "source_sha256": sha,
                "source_metadata_basis": "sha256_verified_offline_video_scan"}
    except (OSError, ValueError, TypeError, AttributeError):
        return {}
