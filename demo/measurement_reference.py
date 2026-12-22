"""A read-only projection of the fixed enterprise measurement reference.

These rows are measurement records, not inference results or predictions. In
particular, a marker on a record is not an established fruit identity.
"""
from __future__ import annotations

import csv
from datetime import datetime
import math
from pathlib import Path
import re


REFERENCE_SOURCE = "outputs/association/实测整理.csv"
_REQUIRED_FIELDS = {
    "measurement_id", "source_label", "aruco_key", "measured_at",
    "dimension_1_cm", "dimension_2_cm", "weight_g", "sugar_value",
    "sugar_note", "fruit_id", "plant_id", "review_status", "reviewer",
}
_NUMERIC_FIELDS = ("dimension_1_cm", "dimension_2_cm", "weight_g", "sugar_value")
_NUMERIC_PATTERN = re.compile(r"[+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?\Z")
_MARKER_PATTERN = re.compile(r"DICT_[A-Za-z0-9_]+:[0-9]+\Z")
_POSITION_PATTERN = re.compile(r"[0-9]+\s*号位\Z")
_REVIEW_STATES = {"待核对", "已确认", "有疑问", "无法确认"}
_UNKNOWN_IDENTITY = {"", "unknown", "null", "none", "n/a", "—", "-", "待核对", "待确认", "未知", "无"}
_MAX_REFERENCE_BYTES = 1_048_576
_MAX_REFERENCE_ROWS = 2_000

_NOTES = (
    "企业实测参考记录；核对状态照原表展示，不是模型推理、果重估计、产量或生长预测。",
    "两个尺寸方向及测量口径待确认，厘米（cm）为原表记录单位；糖度数值的单位未明确，不作单位换算。",
    "码牌与位置仅为来源线索，不能据此完成视频中具体单果配对或跨帧去重。",
    "已确认关联数仅按原表明确已确认、具有果实编号、植株编号及审核记录的实测行计，不能代表视频跟踪或已验证独立果数。",
)


def _unavailable(reason: str) -> dict:
    return {
        "available": False,
        "source": REFERENCE_SOURCE,
        "notes": [reason, *_NOTES],
        "records": [],
        # Unknown/unavailable must not masquerade as an observed zero count.
        "summary": {"count": None, "with_marker_candidate": None,
                    "position_only": None, "confirmed_links": None},
    }


def _text(value: str, *, required: bool = False) -> str:
    value = value.strip()
    if (required and not value) or len(value) > 256 or any(ord(ch) < 32 for ch in value):
        raise ValueError("invalid field")
    return value


def _number(value: str) -> float | None:
    value = value.strip()
    if not value:
        return None
    if len(value) > 80 or not _NUMERIC_PATTERN.fullmatch(value):
        raise ValueError("invalid number")
    number = float(value)
    if not math.isfinite(number) or number < 0:
        raise ValueError("invalid number")
    return number


def _has_identity(value: str) -> bool:
    return value.casefold() not in _UNKNOWN_IDENTITY


def read_measurement_reference(path: Path) -> dict:
    """Return only the documented measurement fields, without modifying the CSV.

    The HTTP handler passes its fixed project path; no request-controlled path
    or raw source row is accepted or returned. Invalid input fails closed.
    """
    try:
        if path.stat().st_size > _MAX_REFERENCE_BYTES:
            return _unavailable("企业实测参考表过大，暂无法安全载入。")
        records = []
        identifiers = set()
        with_marker = position_only = confirmed = 0
        with path.open("r", encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream, strict=True)
            fields = reader.fieldnames
            if not fields or len(fields) != len(set(fields)) or not _REQUIRED_FIELDS.issubset(fields):
                raise ValueError("invalid schema")
            for row in reader:
                if len(records) >= _MAX_REFERENCE_ROWS or None in row or any(row[field] is None for field in fields):
                    raise ValueError("invalid row")
                identifier = _text(row["measurement_id"], required=True)
                if identifier in identifiers:
                    raise ValueError("duplicate identifier")
                identifiers.add(identifier)
                measured_at = _text(row["measured_at"], required=True)
                # The source contains an ISO local date and time, not a day-only date.
                if "T" not in measured_at:
                    raise ValueError("invalid timestamp")
                datetime.fromisoformat(measured_at)
                marker = _text(row["aruco_key"])
                if marker and not _MARKER_PATTERN.fullmatch(marker):
                    raise ValueError("invalid marker candidate")
                source_label = _text(row["source_label"], required=True)
                status = _text(row["review_status"], required=True)
                if status not in _REVIEW_STATES:
                    raise ValueError("invalid review status")
                fruit_id = _text(row["fruit_id"])
                plant_id = _text(row["plant_id"])
                reviewer = _text(row["reviewer"])
                has_marker = bool(marker)
                with_marker += int(has_marker)
                position_only += int(not has_marker and bool(_POSITION_PATTERN.fullmatch(source_label)))
                # A code or position alone is no evidence of a confirmed link.
                confirmed += int(status == "已确认" and all(map(_has_identity, (fruit_id, plant_id, reviewer))))
                records.append({
                    "measurement_id": identifier,
                    "measured_at": measured_at,
                    **{field: _number(row[field]) for field in _NUMERIC_FIELDS},
                    "sugar_note": _text(row["sugar_note"]) or None,
                    "has_marker_candidate": has_marker,
                    "review_status": status,
                })
    except FileNotFoundError:
        return _unavailable("未找到企业实测参考表，相关数据暂不可用。")
    except (OSError, UnicodeError, csv.Error, ValueError):
        # Do not expose exception paths, source rows, reviewer identities or raw text.
        return _unavailable("企业实测参考表无法读取或字段格式无效，请团队核对来源和格式。")

    return {
        "available": True,
        "source": REFERENCE_SOURCE,
        "notes": list(_NOTES),
        "records": records,
        "summary": {"count": len(records), "with_marker_candidate": with_marker,
                    "position_only": position_only, "confirmed_links": confirmed},
    }
