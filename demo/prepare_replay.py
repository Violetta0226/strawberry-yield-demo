"""Unpack and validate a real-run hand-off without approving it for replay.

Usage: python -m demo.prepare_replay capture.json staging_directory

This utility writes manifest.review-pending.json (not manifest.json) and the
original PNG/JPEG bytes. A responsible team member must independently review
the images/model results and fill in the required human provenance fields.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re

from demo.contracts import (ContractError, MAX_FRAMES, decode_image, metadata,
                            number, short_text, validate_context, validate_result)

_SHA = re.compile(r"[0-9a-f]{64}")
_CLASSES = {"immature", "semi_ripe", "ripe"}
_ARCHIVE_LIMIT = 64 * 1024 * 1024
_CAPTURE_LIMIT = 90 * 1024 * 1024
PENDING_MANIFEST = "manifest.review-pending.json"


def _require_sha(value, field):
    if not isinstance(value, str) or not _SHA.fullmatch(value):
        raise ContractError(f"{field} 必须是小写 SHA-256")
    return value


def _json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode("utf-8")


def _nonfinite(_):
    raise ContractError("素材禁止非有限数值")


def unpack_capture(capture_path: Path, output_dir: Path) -> Path:
    """Create a new, explicitly pending review directory. Never overwrite files."""
    capture_path, output_dir = Path(capture_path), Path(output_dir)
    if capture_path.stat().st_size > _CAPTURE_LIMIT:
        raise ContractError("素材文件超过 90 MiB；请减少采样帧数")
    raw = json.loads(capture_path.read_text(encoding="utf-8-sig"), parse_constant=_nonfinite)
    if (not isinstance(raw, dict) or raw.get("schema_version") != 1
            or raw.get("kind") != "unreviewed_model_capture" or raw.get("reviewed") is not False):
        raise ContractError("只接受网页真实运行导出的待审核回放素材")
    source_name = short_text(raw.get("source_name"), "source_name", 255)
    frames = raw.get("frames")
    if not isinstance(frames, list) or not 1 <= len(frames) <= MAX_FRAMES:
        raise ContractError("素材须有 1–60 帧")
    version, model_hash, total = None, None, 0
    has_fruit = False
    records, images = [], []
    for index, item in enumerate(frames):
        if not isinstance(item, dict) or not isinstance(item.get("result"), dict):
            raise ContractError("素材帧缺少原始图片或模型响应")
        image, width, height = decode_image(item.get("image_base64"))
        total += len(image)
        if total > _ARCHIVE_LIMIT:
            raise ContractError("原始帧总大小超过 64 MiB；请减少采样帧数")
        result = item["result"]
        raw_context = result.get("context")
        context = validate_context(raw_context, width, height)
        if context["frame_index"] != index or context["source_name"] != source_name:
            raise ContractError("抽样序号必须从零连续递增，且素材名称一致")
        if any(key in raw_context and raw_context[key] != context[key]
               for key in ("coordinate_space", "frame_index_kind", "timestamp_kind")):
            raise ContractError("素材坐标或时间语义与推理契约不一致")
        digest = hashlib.sha256(image).hexdigest()
        if _require_sha(raw_context.get("input_sha256"), "input_sha256") != digest:
            raise ContractError("原始图片哈希与同帧推理响应不一致；拒绝重编码或混配结果")
        info = metadata(result.get("adapter"))
        info_hash = _require_sha(info.get("model_sha256"), "adapter.model_sha256")
        if not info["capabilities"]["detection"] or not info["capabilities"]["maturity"]:
            raise ContractError("素材必须来自真实草莓检测与成熟度模型，码牌或预览不可代替")
        if version is None:
            version, model_hash = info["version"], info_hash
        elif version != info["version"] or model_hash != info_hash:
            raise ContractError("素材帧的模型版本与权重哈希不一致")
        validated = validate_result(result, info, context)
        if validated["status"] != "ok" or validated["markers"]:
            raise ContractError("素材必须是已完成的草莓模型推理响应")
        if result.get("duration_ms") is not None:
            number(result["duration_ms"], "duration_ms", 0)
        for obj in validated["objects"]:
            maturity = obj["maturity"]
            if (obj["label"] != "strawberry" or obj["bbox_xyxy"] is None
                    or obj["confidence"] is None or maturity is None
                    or maturity["label"] not in _CLASSES or maturity["confidence"] is None):
                raise ContractError("草莓对象必须有原始框、成熟类别和模型置信度")
            has_fruit = True
        filename = f"frame_{index:03d}.png" if image.startswith(b"\x89PNG") else f"frame_{index:03d}.jpg"
        # Retain the raw response, not a rewritten normalized or reviewed result.
        records.append({"file": filename, "result": result})
        images.append((filename, image))
    if not has_fruit:
        raise ContractError("归档素材必须至少有一个实际检测到的草莓对象")
    manifest = {"schema_version": 1, "source_name": source_name,
                "provenance": {"kind": "recorded_model_inference", "reviewed": False,
                               "reviewed_by": "", "reviewed_at": "", "model_version": version,
                               "model_sha256": model_hash, "source_description": ""},
                "frames": records}
    manifest_bytes = _json_bytes(manifest)
    if total + len(manifest_bytes) > _ARCHIVE_LIMIT:
        raise ContractError("原始帧和归档 JSON 合计超过 64 MiB；请减少采样帧数")
    # Build all data before touching the destination. Never activate a replay.
    notes = _json_bytes({"kind": "unreviewed_capture_notes", "captured_at": raw.get("captured_at"),
                         "review_notes": raw.get("review_notes", []),
                         "note": "UI 复核记录仅供团队阅读，不代表已确认归档。"})
    output_dir.mkdir(exist_ok=False, parents=False)
    for filename, image in images:
        with (output_dir / filename).open("xb") as handle:
            handle.write(image)
    pending_path = output_dir / PENDING_MANIFEST
    with pending_path.open("xb") as handle:
        handle.write(manifest_bytes)
    with (output_dir / "review-notes.json").open("xb") as handle:
        handle.write(notes)
    return pending_path


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture_json", type=Path, help="待审核回放素材 JSON")
    parser.add_argument("output_dir", type=Path, help="尚不存在的审核工作目录（父目录须存在）")
    args = parser.parse_args(argv)
    try:
        pending = unpack_capture(args.capture_json, args.output_dir)
    except (OSError, ValueError, TypeError, RecursionError) as exc:
        parser.exit(1, f"素材未通过准备步骤：{exc}\n")
    print(f"已核验原始字节哈希及推理契约，输出待审核草稿：{pending}")
    print("尚未确认、尚未发布。请由团队实际核对检测结果并填写来源/审核信息后再手动部署。")


if __name__ == "__main__":
    main()
