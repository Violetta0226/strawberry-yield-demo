"""Adapter for the team's frozen StrawberrySegmenter; optional CUDA dependencies.

The vendor package remains unchanged. No model imports or checkpoint loading happen
until the first prediction, so the standard-library demo can run without PyTorch.
"""
from __future__ import annotations

import base64
import hashlib
import importlib.util
from pathlib import Path
import sys
import threading


DEMO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SOURCE = DEMO_ROOT / "vendor" / "strawberry_seg_v1"
_IMPORT_LOCK = threading.Lock()


def _load_team_module(source: Path):
    """Resolve the vendor's absolute `_wd` import without polluting sys.path."""
    suffix = hashlib.sha256(str(source).encode("utf-8")).hexdigest()[:16]
    name = "_strawberry_team_segmenter_" + suffix
    with _IMPORT_LOCK:
        if name in sys.modules:
            return sys.modules[name]
        previous = sys.modules.get("_wd")
        helper_spec = importlib.util.spec_from_file_location("_wd", source / "_wd.py")
        helper = importlib.util.module_from_spec(helper_spec)
        try:
            sys.modules["_wd"] = helper
            helper_spec.loader.exec_module(helper)
            spec = importlib.util.spec_from_file_location(name, source / "strawberry_seg.py")
            module = importlib.util.module_from_spec(spec)
            sys.modules[name] = module
            spec.loader.exec_module(module)
            return module
        except Exception:
            sys.modules.pop(name, None)
            raise
        finally:
            if previous is None:
                sys.modules.pop("_wd", None)
            else:
                sys.modules["_wd"] = previous


class TeamYOLOAdapter:
    def __init__(self, config: dict):
        self.source = Path(config.get("source_dir", DEFAULT_SOURCE)).expanduser().resolve()
        self.profile = config.get("profile", "neutral")
        if self.profile not in {"neutral", "enterprise_video1"}:
            raise ValueError("team_yolo profile 只能为 neutral 或 enterprise_video1。")
        self.config_path = (
            DEMO_ROOT / "configs" / "team_neutral.yaml"
            if self.profile == "neutral"
            else self.source / "configs" / "video1.yaml"
        )
        weights = Path(config.get("weights", "weights/best.pt")).expanduser()
        self.weights = weights if weights.is_absolute() else self.source / weights
        self.device = config.get("device", 0)
        if isinstance(self.device, bool) or not isinstance(self.device, int) or self.device < 0:
            raise ValueError("team_yolo device 必须是非负 CUDA 设备编号；该基线不支持 CPU。")
        self._model = None
        self._cv2 = None
        self._np = None
        self._settings = None
        self.metadata = {
            "name": "团队 YOLO26s-seg 双窗基线",
            "version": "strawberry-seg-demo-v1",
            "description": "原团队分割与三类成熟度模型；CUDA/FP16，原图坐标，无物理尺寸预测。",
            "capabilities": {
                "detection": True,
                "segmentation": True,
                "maturity": True,
                "pixel_size": True,
                "physical_size": False,
                "markers": False,
            },
            "ready": False,
            "readiness_note": "首次推理加载模型，需要 CUDA/FP16；未完成当前机器上的真实推理验证。",
            "profile": self.profile,
            "input_constraint": "uint8 BGR；H < W < 2H；浏览器保持原图尺寸。",
            "maturity_classes": ["immature", "semi_ripe", "ripe"],
            "instance_ids": "frame_local",
        }
        if self.weights.is_file():
            with self.weights.open("rb") as stream:
                self.metadata["model_sha256"] = hashlib.file_digest(stream, "sha256").hexdigest()

    def _load(self):
        if self._model is not None:
            return
        for file in (self.source / "strawberry_seg.py", self.source / "_wd.py", self.weights, self.config_path):
            if not file.is_file():
                raise RuntimeError(f"团队模型材料缺失：{file}。请核对 source_dir、weights 和 profile。")
        try:
            import cv2
            import numpy as np
            import yaml
            import torch
            if not torch.cuda.is_available():
                raise RuntimeError("团队基线需要可用的 CUDA GPU 与 FP16；当前环境未检测到 CUDA，不能改为 CPU 推理。")
            settings = yaml.safe_load(self.config_path.read_text(encoding="utf-8"))
            module = _load_team_module(self.source)
            model = module.StrawberrySegmenter(self.config_path, weights=self.weights, device=self.device)
        except ModuleNotFoundError as exc:
            raise RuntimeError(
                f"团队模型依赖缺失（{exc.name}）。请在团队验证过的 Linux/WSL2 CUDA 环境安装 vendor/"
                "strawberry_seg_v1/requirements.txt 与其 README 指定的 PyTorch，再用该环境启动此服务。"
            ) from exc
        except Exception as exc:
            raise RuntimeError(f"团队模型加载失败：{exc}") from exc
        self._cv2, self._np, self._settings, self._model = cv2, np, settings, model
        self.metadata.update({"ready": True, "readiness_note": "模型已加载；推理使用团队 CUDA/FP16 双窗流程。"})

    def predict(self, image_bytes: bytes, context: dict) -> dict:
        # The HTTP layer has already checked these dimensions against the image
        # header. Reject unsupported layouts before allocating a CUDA model.
        height, width = context.get("height", 0), context.get("width", 0)
        if not height < width < 2 * height:
            raise ValueError(f"团队双窗基线要求 H < W < 2H；当前为 {width}×{height}。请提供符合要求的横屏素材。")
        self._load()
        cv2, np = self._cv2, self._np
        # Browser canvas sends orientation-normalized PNG; no further rotation,
        # mirroring, resizing or color adjustment occurs in this adapter.
        image = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        if image is None:
            raise ValueError("团队模型无法解码输入图像，请使用浏览器能打开的图片或视频。")
        height, width = image.shape[:2]
        if not height < width < 2 * height:
            raise ValueError(f"团队双窗基线要求 H < W < 2H；当前为 {width}×{height}。请提供符合要求的横屏素材。")
        if context.get("width") != width or context.get("height") != height:
            raise ValueError("输入图像像素尺寸与帧上下文不一致，已停止推理以防坐标错位。")
        source_index = context.get("source_frame_index")
        segments = self._settings.get("white_balance", {}).get("segments", [])
        if segments and source_index is None:
            raise ValueError("此白平衡配置含原视频帧号区间，但没有精确 source_frame_index；采样序号不能代替原帧号。")
        if source_index is not None and (isinstance(source_index, bool) or not isinstance(source_index, int) or source_index < 0):
            raise ValueError("source_frame_index 必须是原视频的非负整数帧号。")
        timestamp_s = float(context.get("timestamp_s", 0.0) or 0.0)
        # With no frame-dependent segments the index cannot affect prediction;
        # use a local index only internally and never report it as source identity.
        frame = self._model.predict_frame(image, source_index if source_index is not None else 0, timestamp_s)
        objects = []
        hidden = 0
        colors = {"immature": (43, 135, 85), "semi_ripe": (239, 168, 45), "ripe": (215, 61, 82)}
        for instance in frame["instances"]:
            if not instance["visible"]:
                hidden += 1
                continue
            mask = np.asarray(instance["mask"], dtype=bool)
            rgba = np.zeros((*mask.shape, 4), dtype=np.uint8)
            rgba[mask, :3] = colors[instance["label"]]
            rgba[mask, 3] = 255
            ok, png = cv2.imencode(".png", cv2.cvtColor(rgba, cv2.COLOR_RGBA2BGRA))
            if not ok:
                raise RuntimeError("ROI 分割掩膜 PNG 编码失败。")
            objects.append({
                "id": str(instance["id"]),
                "label": "strawberry",
                "confidence": float(instance["conf"]),
                "bbox_xyxy": [float(v) for v in instance["box"]],
                "polygon": None,
                "mask": {"roi": [int(v) for v in instance["roi"]], "png_base64": base64.b64encode(png.tobytes()).decode("ascii")},
                "maturity": {"label": instance["label"], "confidence": float(instance["conf"])},
                "measurements": [{"name": "mask_area", "value": int(mask.sum()), "unit": "px²", "method": "mask_pixel_count", "calibration_reference": None}],
            })
        warnings = [
            "成熟度来自分割模型三类标签；所示分数与实例分类分数相同，不是独立校准的成熟度概率。",
            "实例 ID 每帧重新分配；逐帧结果不能用于跨帧去重计数或未来成熟时间预测。",
            "mask_area 为可见分割区域的像素面积，未标定为毫米、厘米、重量或真实果实大小。",
            f"团队留存阈值为 {self._settings.get('retain_conf', 0.10):g}，显示阈值为 {self._settings['display_conf']:g}；另有 {hidden} 个保留候选低于显示阈值而未显示。",
        ]
        warnings.append(
            "当前使用中性白平衡 [1,1,1]；新场景尚未验证。"
            if self.profile == "neutral"
            else "当前显式使用企业视频1专用白平衡增益；其他拍摄场景需团队重新确认。"
        )
        return {"status": "ok", "objects": objects, "markers": [], "warnings": warnings}


def create_adapter(config: dict):
    return TeamYOLOAdapter(config)
