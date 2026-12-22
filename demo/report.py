"""Optional one-page report for one selected observation, not a new model API."""
from __future__ import annotations

import base64
import binascii
import io
import math
import os
from pathlib import Path


class ReportUnavailable(RuntimeError):
    pass


def _text(value, limit=160):
    if value is None:
        return "未提供"
    if not isinstance(value, (str, int, float, bool)):
        return "未提供"
    return " ".join(str(value).split())[:limit] or "未提供"


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (float, int)) or not math.isfinite(value):
        return None
    return value


def _count(value):
    return value if type(value) is int and 0 <= value <= 10000000 else 0


def _dict(value):
    return value if isinstance(value, dict) else {}


def _list(value):
    return value if isinstance(value, list) else []


def summarize_report(document):
    """Derive counts from the same selected frame instances; never impute yield."""
    if not isinstance(document, dict) or document.get("schema_version") != 1:
        raise ValueError("invalid report")
    mode = document.get("run_mode")
    if mode not in ("real", "demo"):
        raise ValueError("invalid mode")
    frame = _dict(document.get("frame"))
    if frame.get("status") not in ("ok", "unavailable"):
        raise ValueError("valid selected frame required")
    context = _dict(frame.get("context"))
    if type(context.get("frame_index")) is not int or context["frame_index"] < 0:
        raise ValueError("invalid frame index")
    adapter = _dict(frame.get("adapter"))
    caps = _dict(adapter.get("capabilities"))
    objects = _list(frame.get("objects"))
    if len(objects) > 1500 or any(not isinstance(obj, dict) for obj in objects):
        raise ValueError("invalid objects")
    valid = frame["status"] == "ok"
    detection = valid and caps.get("detection") is True
    maturity = detection and caps.get("maturity") is True
    stages = {key: None for key in ("immature", "semi_ripe", "ripe", "other")}
    if maturity:
        stages = dict.fromkeys(stages, 0)
        for obj in objects:
            label = _dict(obj.get("maturity")).get("label")
            stages[label if label in ("immature", "semi_ripe", "ripe") else "other"] += 1
    review = next((row for row in _list(document.get("reviews")) if isinstance(row, dict) and row.get("frame_index") == context["frame_index"]), {})
    review_counts = {}
    for item in _list(review.get("object_reviews")):
        status = _text(_dict(item).get("status"), 40)
        review_counts[status] = review_counts.get(status, 0) + 1
    markers = _count(frame.get("marker_count")) if valid and caps.get("markers") is True else None
    def score_range(values):
        scores = [v for value in values if (v := _number(value)) is not None and 0 <= v <= 1]
        if not scores:
            return "未提供"
        return f"{min(scores):.3f} – {max(scores):.3f}" if min(scores) != max(scores) else f"{scores[0]:.3f}"
    score_detection = score_range(obj.get("confidence") for obj in objects) if detection else "未提供"
    score_maturity = score_range(_dict(obj.get("maturity")).get("confidence") for obj in objects) if maturity else "未提供"
    physical = []
    if valid and caps.get("physical_size") is True:
        for obj in objects:
            for item in _list(obj.get("measurements")):
                row = _dict(item)
                if row.get("unit") in ("mm", "cm", "mm²", "cm²", "mm2", "cm2") and _number(row.get("value")) is not None and row.get("method") and row.get("calibration_reference"):
                    physical.append(f"{_text(obj.get('id'), 18)} {_text(row.get('name'), 24)} {row['value']:g} {_text(row['unit'], 5)}")
    return {"mode": mode, "source": _dict(document.get("source")), "frame": frame, "context": context,
            "adapter": adapter, "count": len(objects) if detection else None, "stages": stages,
            "markers": markers, "physical": physical, "review": review, "review_counts": review_counts,
            "score_detection": score_detection, "score_maturity": score_maturity,
            "provenance": _dict(document.get("provenance"))}


def build_report(document):
    summary = summarize_report(document)
    try:
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.utils import ImageReader
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.cidfonts import UnicodeCIDFont
        from reportlab.pdfbase.ttfonts import TTFont
        from reportlab.pdfgen import canvas
    except ImportError as exc:
        raise ReportUnavailable("PDF 报告为可选功能，请在运行 Demo 的 Python 环境安装 reportlab。") from exc

    # Embed a local Chinese TrueType font when available. The standard CID font
    # is a portable fallback, not an additional font download.
    font = "STSong-Light"
    local_font = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "simsun.ttc"
    try:
        if local_font.is_file():
            font = "StrawberrySong"
            if font not in pdfmetrics.getRegisteredFontNames():
                pdfmetrics.registerFont(TTFont(font, str(local_font), subfontIndex=0))
        elif font not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(UnicodeCIDFont(font))
    except Exception:
        font = "STSong-Light"
        if font not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(UnicodeCIDFont(font))

    stream = io.BytesIO()
    pdf = canvas.Canvas(stream, pagesize=A4, pageCompression=1)
    pdf.setTitle("草莓植物工厂 · 单帧观测报告")
    pdf.setAuthor("Strawberry Production Forecast System")
    W, H = A4
    ink, green, muted, sep, cream = map(colors.HexColor, ["#203c2b", "#315f3a", "#586b5c", "#dce3d5", "#f4f5ed"])
    margin = 37

    def line(value, x, y, size=10, color=ink):
        pdf.setFillColor(color)
        pdf.setFont(font, size)
        pdf.drawString(x, y, value)

    def fit(value, y, x=margin, width=W - 2 * margin, size=10, max_lines=2, color=ink):
        lines, current = [], ""
        for char in _text(value, 1500):
            candidate = current + char
            if pdfmetrics.stringWidth(candidate, font, size) > width:
                if len(lines) == max_lines - 1:
                    while current and pdfmetrics.stringWidth(current + "…", font, size) > width:
                        current = current[:-1]
                    lines.append(current + "…")
                    break
                lines.append(current)
                current = char
            else:
                current = candidate
        else:
            if current:
                lines.append(current)
        for index, part in enumerate(lines):
            line(part, x, y - index * (size + 4), size, color)
        return y - len(lines) * (size + 4)

    def rule(y):
        pdf.setStrokeColor(sep)
        pdf.setLineWidth(.65)
        pdf.line(margin, y, W - margin, y)

    src, ctx = summary["source"], summary["context"]
    source_name = _text(ctx.get("source_name") or src.get("name"), 140)
    mode = "已核验模型历史回放" if summary["mode"] == "demo" else "真实运行 · 当前本次采样"
    if summary["provenance"].get("kind") == "pc_sdk_inspection":
        mode = "完整巡检 · 原始关键帧"
    if ctx.get("pc_fit"):
        mode = "等比适配识别 · 非原生输入，精度待验证"
    if summary["provenance"].get("synthetic"):
        mode = "演示数据 · 模型组合成短片 · 本机实际推理"
    if summary["mode"] == "demo" and summary["provenance"].get("kind") != "recorded_model_inference":
        mode = "历史回放 · 来源未确认"
    pdf.setFillColor(green)
    pdf.rect(0, H - 8, W, 8, fill=1, stroke=0)
    line("STRAWBERRY PRODUCTION FORECAST SYSTEM", margin, H - 29, 8, muted)
    line("草莓植物工厂 · 单帧观测报告", margin, H - 57, 24, ink)
    line(mode, margin, H - 78, 11, green)
    fit(f"生成时间：{_text(document.get('exported_at'), 42)}  |  来源：{source_name}", H - 96, size=9, max_lines=2, color=muted)
    rule(H - 125)

    adapter = summary["adapter"]
    frame_number = ctx["frame_index"] + 1
    timestamp = _number(ctx.get("timestamp_s"))
    timestamp_part = f"约 {timestamp:g} 秒" if timestamp is not None else "无视频时间戳"
    if ctx.get("timestamp_kind") == "source_pts" and timestamp is not None:
        timestamp_part = f"原帧 {_count(ctx.get('source_frame_index'))} · {timestamp:.3f} 秒"
    fit(f"适配器：{_text(adapter.get('name'))}  /  {_text(adapter.get('version'), 55)}", H - 142, size=10, max_lines=2)
    line(f"采样第 {frame_number} 帧（{timestamp_part}）  |  已返回 {_count(document.get('completed_frames'))} 帧  ·  错误 {_count(document.get('error_count'))} 项", margin, H - 174, 10)

    # Fixed image area; invalid or missing images stay explicitly absent.
    img_y, img_h, img_w = H - 399, 210, W - 2 * margin
    pdf.setFillColor(cream)
    pdf.roundRect(margin, img_y, img_w, img_h, 6, fill=1, stroke=0)
    image = document.get("image_jpeg")
    drawn = False
    if isinstance(image, str) and 0 < len(image) < 2_400_000:
        try:
            data = base64.b64decode(image, validate=True)
            if not data.startswith(b"\xff\xd8"):
                raise ValueError("not JPEG")
            reader = ImageReader(io.BytesIO(data))
            iw, ih = reader.getSize()
            if iw <= 0 or ih <= 0 or iw * ih > 2_000_000:
                raise ValueError("invalid preview dimensions")
            scale = min(img_w / iw, img_h / ih)
            pdf.drawImage(reader, margin + (img_w - iw * scale) / 2, img_y + (img_h - ih * scale) / 2,
                          width=iw * scale, height=ih * scale, preserveAspectRatio=True)
            drawn = True
        except (ValueError, binascii.Error, OSError):
            pass
    if not drawn:
        line("本次未保存观察画面；报告仅包含选定帧摘要。", margin + 30, img_y + img_h / 2, 12, muted)
    line("选定采样帧 · 页面原始观察叠加图（如有）", margin, img_y - 15, 8, muted)

    y = img_y - 42
    line("识别结果 · 本帧", margin, y, 15, green)
    data = [("可见果实", summary["count"]), ("青果", summary["stages"]["immature"]), ("转色果", summary["stages"]["semi_ripe"]),
            ("成熟果", summary["stages"]["ripe"]), ("未确认", summary["stages"]["other"])]
    cell = (W - 2 * margin) / len(data)
    for i, (label, value) in enumerate(data):
        x = margin + i * cell
        line(label, x, y - 22, 9, muted)
        line(str(value) if value is not None else "—", x, y - 47, 23, ink)
    line("码牌候选：" + (str(summary["markers"]) if summary["markers"] is not None else "未提供") + "（非果实）", margin, y - 68, 10, muted)
    line(f"检测分数范围：{summary['score_detection']}  |  成熟度分数范围：{summary['score_maturity']}（非校准概率）", margin, y - 83, 9, muted)
    rule(y - 94)

    y -= 113
    review = summary["review"]
    line("人工复核与量测依据", margin, y, 14, green)
    status = {"pending": "待复核", "reviewed": "已复核", "issues": "有待核问题"}.get(review.get("frame_status"), "待复核")
    reviewed = sum(summary["review_counts"].values())
    line(f"帧复核状态：{status}  ·  已记录实例复核 {reviewed} 项（不改变原始模型结果）", margin, y - 19, 9)
    rc = summary["review_counts"]
    line(f"其中确认正确：{rc.get('accepted', 0)}  ·  疑似误检：{rc.get('false_positive', 0)}  ·  需核实：{rc.get('uncertain', 0)}", margin, y - 33, 9, muted)
    notes = review.get("missed_detection_notes") or review.get("frame_notes")
    if notes:
        fit(f"复核备注：{_text(notes, 180)}", y - 48, size=8, max_lines=2, color=muted)
    else:
        line("复核备注：未记录；不能据此认定无漏检或误检。", margin, y - 48, 8, muted)
    physical = summary["physical"]
    fit("物理尺寸：" + ("；".join(physical[:3]) + ("；详见 JSON" if len(physical) > 3 else "") if physical else "未返回可核验标定量测"), y - 77, size=9, max_lines=2)
    line("重量、整株 / 层 / 棚产量、未来上市量：本帧报告不推算。", margin, y - 107, 9, ink)
    provenance = summary["provenance"]
    if summary["mode"] == "demo":
        fit(f"归档审核：{_text(provenance.get('reviewed_by'), 75)}  /  {_text(provenance.get('reviewed_at'), 40)}", y - 127, size=8, max_lines=2, color=muted)
    else:
        fit("来源说明：同次真实运行返回结果，复核是人工记录，不代表真实精度已验证。", y - 127, size=8, max_lines=2, color=muted)
    rule(54)
    line("仅代表所选独立帧。本报告不是模型精度评估，也不构成产量或预测结论。", margin, 38, 8, muted)
    line("完整原始实例、掩膜、置信度与复核记录请查看同次 JSON / CSV 导出。", margin, 25, 8, muted)
    pdf.showPage()
    pdf.save()
    return stream.getvalue()
