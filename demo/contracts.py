"""Small, model-independent contract. Unsupported values must stay absent/null."""
from __future__ import annotations

import base64
import math
import struct

CAPABILITIES = ("detection", "segmentation", "maturity", "pixel_size", "physical_size", "markers")
MAX_IMAGE_BYTES = 16 * 1024 * 1024
MAX_PIXELS = 20_000_000
MAX_FRAMES = 60


class ContractError(ValueError):
    pass


def number(value, field, minimum=None, maximum=None):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ContractError(f"{field} 必须是有限数值")
    if minimum is not None and value < minimum or maximum is not None and value > maximum:
        raise ContractError(f"{field} 超出有效范围")
    return value


def short_text(value, field, maximum=500):
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ContractError(f"{field} 必须是非空文本（不超过 {maximum} 字符）")
    return value


def image_dimensions(data: bytes):
    """Inspect PNG/JPEG dimensions without loading optional image libraries."""
    if data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) >= 33 and data[12:16] == b"IHDR":
        width, height = struct.unpack(">II", data[16:24])
        return width, height
    if data.startswith(b"\xff\xd8"):
        pos = 2
        sof = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
        while pos + 4 <= len(data):
            if data[pos] != 0xFF:
                break
            while pos < len(data) and data[pos] == 0xFF:
                pos += 1
            if pos >= len(data):
                break
            marker = data[pos]
            pos += 1
            if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
                continue
            if marker == 0xDA or pos + 2 > len(data):
                break
            length = int.from_bytes(data[pos:pos + 2], "big")
            if length < 2 or pos + length > len(data):
                break
            if marker in sof and length >= 8:
                height, width = struct.unpack(">HH", data[pos + 3:pos + 7])
                return width, height
            pos += length
    raise ContractError("仅接受浏览器解码后生成的 PNG / JPEG 帧；图片头无效")


def decode_image(value):
    if not isinstance(value, str) or len(value) > ((MAX_IMAGE_BYTES + 2) // 3) * 4:
        raise ContractError("图像超过 16 MiB 限制")
    try:
        data = base64.b64decode(value, validate=True)
    except (ValueError, TypeError) as exc:
        raise ContractError("图像 Base64 无效") from exc
    return validate_image_bytes(data)


def validate_image_bytes(data):
    if len(data) > MAX_IMAGE_BYTES:
        raise ContractError("图像超过 16 MiB 限制")
    width, height = image_dimensions(data)
    if not width or not height or width * height > MAX_PIXELS:
        raise ContractError("图像尺寸必须大于 0，且不超过 2000 万像素")
    return data, width, height


def validate_context(value, width, height):
    if not isinstance(value, dict):
        raise ContractError("缺少帧上下文 context")
    if value.get("source_kind") not in ("image", "video"):
        raise ContractError("source_kind 必须是 image 或 video")
    if value.get("width") != width or value.get("height") != height:
        raise ContractError("上下文宽高与编码图像不一致")
    frame_index = value.get("frame_index")
    if type(frame_index) is not int or not 0 <= frame_index < MAX_FRAMES:
        raise ContractError("frame_index 是本次抽样序号，范围为 0–59")
    timestamp = value.get("timestamp_s")
    if timestamp is not None:
        number(timestamp, "timestamp_s", 0)
    result = {
        "source_name": short_text(value.get("source_name"), "source_name", 255),
        "source_kind": value["source_kind"], "frame_index": frame_index,
        "timestamp_s": timestamp, "width": width, "height": height,
        "coordinate_space": "browser_decoded_frame",
        "frame_index_kind": "sample_ordinal",
        "timestamp_kind": "browser_seek_target" if value["source_kind"] == "video" else None,
    }
    # Only an exact-decoder integration may supply this; the browser never fabricates it.
    if "pc_fit" in value:
        if type(value["pc_fit"]) is not bool:
            raise ContractError("pc_fit 必须为布尔值")
        result["pc_fit"] = value["pc_fit"]
    if value.get("source_frame_index") is not None:
        index = value["source_frame_index"]
        if type(index) is not int or index < 0:
            raise ContractError("source_frame_index 必须是已知的非负原视频帧号")
        result["source_frame_index"] = index
    return result


def metadata(value):
    if not isinstance(value, dict):
        raise ContractError("适配器 metadata 必须是字典")
    caps = value.get("capabilities", {})
    if not isinstance(caps, dict):
        raise ContractError("capabilities 必须是字典")
    normalized = {}
    for key in CAPABILITIES:
        flag = caps.get(key, False)
        if type(flag) is not bool:
            raise ContractError(f"capabilities.{key} 必须是布尔值")
        normalized[key] = flag
    result = {
        "name": short_text(value.get("name"), "adapter.name", 150),
        "version": short_text(value.get("version", "unspecified"), "adapter.version", 150),
        "description": short_text(value.get("description", "未提供适配器说明"), "adapter.description", 1500),
        "capabilities": normalized,
    }
    for key in ("ready", "readiness_note", "profile", "model_sha256", "input_constraint", "maturity_classes", "instance_ids"):
        if key in value:
            result[key] = value[key]
    return result


def confidence(value, field):
    return None if value is None else number(value, field, 0, 1)


def points(value, field, width, height, count=None):
    if not isinstance(value, (list, tuple)) or not 3 <= len(value) <= 100_000:
        raise ContractError(f"{field} 必须包含至少三个二维点")
    if count is not None and len(value) != count:
        raise ContractError(f"{field} 必须包含 {count} 个点")
    result = []
    for p in value:
        if not isinstance(p, (list, tuple)) or len(p) != 2:
            raise ContractError(f"{field} 点格式错误")
        result.append([number(p[0], field, 0, width), number(p[1], field, 0, height)])
    return result


def validate_result(value, info, context):
    if not isinstance(value, dict) or value.get("status") not in ("ok", "unavailable"):
        raise ContractError("适配器必须返回 status=ok 或 unavailable")
    caps = info["capabilities"]
    width, height = context["width"], context["height"]
    objects, markers = value.get("objects", []), value.get("markers", [])
    if not isinstance(objects, list) or not isinstance(markers, list) or len(objects) + len(markers) > 1500:
        raise ContractError("适配器对象列表格式或数量无效")
    if value["status"] == "unavailable" and (objects or markers):
        raise ContractError("不可用的推理不得携带检测结果")
    if objects and not any(caps[k] for k in ("detection", "segmentation", "maturity", "pixel_size", "physical_size")):
        raise ContractError("适配器未声明草莓输出能力")
    out = []
    ids = set()
    for obj in objects:
        if not isinstance(obj, dict):
            raise ContractError("对象必须是字典")
        identifier = short_text(str(obj.get("id", "")), "object.id", 150)
        if identifier in ids:
            raise ContractError("帧内 object.id 重复")
        ids.add(identifier)
        box = obj.get("bbox_xyxy")
        if box is not None:
            if not caps["detection"] or not isinstance(box, (list, tuple)) or len(box) != 4:
                raise ContractError("未声明检测能力或检测框格式无效")
            box = [number(box[0], "bbox.x1", 0, width), number(box[1], "bbox.y1", 0, height),
                   number(box[2], "bbox.x2", 0, width), number(box[3], "bbox.y2", 0, height)]
            if box[2] <= box[0] or box[3] <= box[1]:
                raise ContractError("检测框必须有正宽高")
        polygon = obj.get("polygon")
        if polygon is not None:
            if not caps["segmentation"]:
                raise ContractError("未声明分割能力，不可返回 polygon")
            polygon = points(polygon, "polygon", width, height)
        maturity = obj.get("maturity")
        if maturity is not None:
            if not caps["maturity"] or not isinstance(maturity, dict):
                raise ContractError("未声明成熟度能力或格式无效")
            maturity = {"label": short_text(maturity.get("label"), "maturity.label", 100),
                        "confidence": confidence(maturity.get("confidence"), "maturity.confidence")}
        measurements = []
        raw_measurements = obj.get("measurements", [])
        if not isinstance(raw_measurements, list) or len(raw_measurements) > 100:
            raise ContractError("measurements 必须是至多 100 项的列表")
        for item in raw_measurements:
            if not isinstance(item, dict):
                raise ContractError("measurements 项必须是字典")
            unit = item.get("unit")
            pixel = unit in ("px", "px²", "px2")
            if unit not in ("px", "px²", "px2", "mm", "cm", "mm²", "cm²", "mm2", "cm2"):
                raise ContractError("尺寸单位仅接受显式像素或长度/面积单位")
            if not caps["pixel_size" if pixel else "physical_size"]:
                raise ContractError("返回了未声明支持的尺寸能力")
            method = short_text(item.get("method"), "measurement.method", 200)
            reference = item.get("calibration_reference")
            if not pixel and not reference:
                raise ContractError("物理尺寸必须说明标定或模型估计依据 calibration_reference")
            measurements.append({"name": short_text(item.get("name"), "measurement.name", 150),
                                 "value": number(item.get("value"), "measurement.value", 0),
                                 "unit": unit, "method": method,
                                 "calibration_reference": short_text(reference, "calibration_reference", 1000) if reference else None})
        record = {"id": identifier, "label": short_text(obj.get("label"), "object.label", 150),
                  "confidence": confidence(obj.get("confidence"), "object.confidence"),
                  "bbox_xyxy": box, "polygon": polygon, "maturity": maturity, "measurements": measurements}
        mask = obj.get("mask")
        if mask is not None:
            if not caps["segmentation"] or not isinstance(mask, dict):
                raise ContractError("未声明分割能力或 mask 格式无效")
            roi = mask.get("roi")
            if not isinstance(roi, (list, tuple)) or len(roi) != 4 or any(type(x) is not int for x in roi):
                raise ContractError("mask.roi 必须是四个整数")
            x0, y0, x1, y1 = roi
            if not 0 <= x0 < x1 <= width or not 0 <= y0 < y1 <= height:
                raise ContractError("mask.roi 超出原图范围")
            data, mw, mh = decode_image(mask.get("png_base64"))
            if not data.startswith(b"\x89PNG") or (mw, mh) != (x1 - x0, y1 - y0):
                raise ContractError("mask PNG 尺寸与 ROI 不一致")
            record["mask"] = {"roi": list(roi), "png_base64": mask["png_base64"]}
        out.append(record)
    if markers and not caps["markers"]:
        raise ContractError("适配器未声明码牌能力")
    marker_out = []
    for marker in markers:
        marker_id = marker.get("marker_id_candidate")
        if type(marker_id) is not int or marker_id < 0 or marker.get("status") != "decoded_unverified":
            raise ContractError("码牌必须保留候选状态与非负整数候选 ID")
        marker_out.append({"dictionary": short_text(marker.get("dictionary"), "marker.dictionary", 100),
                           "marker_id_candidate": marker_id,
                           "corners": points(marker.get("corners"), "marker.corners", width, height, 4),
                           "status": "decoded_unverified"})
    warnings = value.get("warnings", [])
    if not isinstance(warnings, list) or len(warnings) > 100:
        raise ContractError("warnings 必须是文本列表")
    return {"status": value["status"], "objects": out, "markers": marker_out,
            "warnings": [short_text(w, "warning", 2000) for w in warnings]}
