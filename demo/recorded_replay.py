"""A fixed, opt-in archive of team-reviewed inference, never a synthetic detector.

An archive is accepted only after provenance, original image byte hashes, and
every frame's existing result contract agree. It remains a historical replay;
availability does not say the local CUDA runtime is ready.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from demo.contracts import (ContractError, MAX_FRAMES, MAX_IMAGE_BYTES, MAX_PIXELS,
                            image_dimensions, metadata, number, short_text,
                            validate_context, validate_result)


REPLAY_SOURCE = Path(__file__).resolve().parent / "replay" / "manifest.json"
_MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
_MODEL_CLASSES = {"immature", "semi_ripe", "ripe"}
_SHA256 = re.compile(r"[0-9a-f]{64}")
_FRAME_FILENAME = re.compile(r"[a-zA-Z0-9_-]+\.(?:png|jpe?g)", re.IGNORECASE)


@dataclass(frozen=True)
class RecordedReplay:
    manifest: dict
    images: tuple[tuple[str, bytes], ...] = ()

    def frame(self, index: int):
        return self.images[index] if 0 <= index < len(self.images) else None


def _unavailable(reason: str) -> RecordedReplay:
    return RecordedReplay({"available": False, "reason": reason, "frames": []})


def _sha(value, field):
    if not isinstance(value, str) or not _SHA256.fullmatch(value):
        raise ContractError(f"{field} 必须是小写 SHA-256")
    return value


def _reject_nonfinite(_):
    raise ContractError("归档禁止非有限数值")


def _provenance(raw):
    if not isinstance(raw, dict):
        raise ContractError("归档缺少来源")
    if raw.get("kind") != "recorded_model_inference" or raw.get("reviewed") is not True:
        raise ContractError("归档必须是已经团队确认的原始模型推理记录")
    date = short_text(raw.get("reviewed_at"), "reviewed_at", 80)
    datetime.fromisoformat(date.replace("Z", "+00:00"))
    return {
        "kind": "recorded_model_inference",
        "reviewed": True,
        "reviewed_by": short_text(raw.get("reviewed_by"), "reviewed_by", 200),
        "reviewed_at": date,
        "model_version": short_text(raw.get("model_version"), "model_version", 150),
        "model_sha256": _sha(raw.get("model_sha256"), "model_sha256"),
        "source_description": short_text(raw.get("source_description"), "source_description", 750),
    }


def read_recorded_replay(path: Path = REPLAY_SOURCE) -> RecordedReplay:
    """Snapshot a bounded local archive into memory so images cannot change
    independently of the validated result while the service is running.
    """
    try:
        if not path.is_file():
            return _unavailable("暂无经过团队确认的草莓模型检测录像/结果归档。请提供原始影像帧、同帧模型输出和审核来源；当前不会用标注、码牌或示意图冒充检测结果。")
        directory = path.parent.resolve()
        if path.resolve().parent != directory:
            raise ContractError("manifest 不得链接到其他目录")
        json_size = path.stat().st_size
        if json_size > _MAX_ARCHIVE_BYTES:
            raise ContractError("归档超过大小限制")
        raw = json.loads(path.read_text(encoding="utf-8-sig"), parse_constant=_reject_nonfinite)
        if not isinstance(raw, dict) or raw.get("schema_version") != 1:
            raise ContractError("不支持的归档结构")
        source_name = short_text(raw.get("source_name"), "source_name", 255)
        provenance = _provenance(raw.get("provenance"))
        frames = raw.get("frames")
        if not isinstance(frames, list) or not 1 <= len(frames) <= MAX_FRAMES:
            raise ContractError("归档须有 1–60 帧")
        records, images = [], []
        has_strawberry = False
        total = json_size
        for index, item in enumerate(frames):
            if not isinstance(item, dict) or not isinstance(item.get("result"), dict):
                raise ContractError("归档帧格式不正确")
            filename = item.get("file")
            if not isinstance(filename, str) or not _FRAME_FILENAME.fullmatch(filename):
                raise ContractError("帧文件必须为当前归档目录下的 PNG/JPEG 文件")
            image_path = (directory / filename).resolve()
            if image_path.parent != directory or not image_path.is_file():
                raise ContractError("归档帧不存在或不在归档目录")
            size = image_path.stat().st_size
            total += size
            if size > MAX_IMAGE_BYTES or total > _MAX_ARCHIVE_BYTES:
                raise ContractError("归档图片超过大小限制")
            image = image_path.read_bytes()
            width, height = image_dimensions(image)
            if not width or not height or width * height > MAX_PIXELS:
                raise ContractError("归档帧尺寸无效")
            mime = "image/png" if image.startswith(b"\x89PNG") else "image/jpeg"
            result = item["result"]
            raw_context = result.get("context")
            context = validate_context(raw_context, width, height)
            if context["frame_index"] != index:
                raise ContractError("归档帧抽样序号须从零连续递增")
            if any(key in raw_context and raw_context[key] != context[key]
                   for key in ("coordinate_space", "frame_index_kind", "timestamp_kind")):
                raise ContractError("归档坐标或时间语义与推理契约不一致")
            actual_hash = hashlib.sha256(image).hexdigest()
            if _sha(raw_context.get("input_sha256"), "input_sha256") != actual_hash:
                raise ContractError("原始帧哈希与同帧推理记录不匹配")
            context["input_sha256"] = actual_hash
            info = metadata(result.get("adapter"))
            if (not info["capabilities"]["detection"] or not info["capabilities"]["maturity"]
                    or info.get("model_sha256") != provenance["model_sha256"]
                    or info["version"] != provenance["model_version"]):
                raise ContractError("归档模型版本、哈希或草莓成熟度能力不匹配")
            validated = validate_result(result, info, context)
            if validated["status"] != "ok" or validated["markers"]:
                raise ContractError("归档必须为已完成且有效的草莓模型推理")
            for obj in validated["objects"]:
                maturity = obj["maturity"]
                if (obj["label"] != "strawberry" or obj["bbox_xyxy"] is None
                        or obj["confidence"] is None or maturity is None
                        or maturity["label"] not in _MODEL_CLASSES or maturity["confidence"] is None):
                    raise ContractError("草莓归档对象必须含原始检测框、成熟类别与模型置信度")
                has_strawberry = True
            # Historical service duration only; never calculate current FPS from it.
            duration = result.get("duration_ms")
            validated.update({"adapter": info, "context": context,
                              "duration_ms": None if duration is None else number(duration, "duration_ms", 0)})
            records.append({"image_url": f"/api/demo-replay/frame/{index}", "context": context,
                            "result": validated})
            images.append((mime, image))
        if not has_strawberry:
            raise ContractError("归档中没有已确认的可见草莓检测对象")
        manifest = {"available": True, "source_name": source_name,
                    "source": {"name": source_name, "kind": "image"},
                    "provenance": provenance, "frames": records}
        # Reject copied metadata containing any non-standard JSON values before serving.
        json.dumps(manifest, ensure_ascii=False, allow_nan=False)
        return RecordedReplay(manifest, tuple(images))
    except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError):
        return _unavailable("草莓模型回放归档未通过格式、审核来源、原始图像哈希或检测契约核对；未发布归档结果。请参考 demo/replay/README.md 重新提供已确认记录。")

