"""PC SDK v1 adapter. The upstream release, thresholds and weights stay intact."""
from __future__ import annotations

import base64
import hashlib
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from time import perf_counter
import json
from demo.pc_metrics import SDKMeter
from dataclasses import dataclass
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SDK_DIR = ROOT / "demo/vendor/pc_sdk_f3_20261221"
SDK_VERSION = "2026.12.21"
RACK = SDK_DIR / "examples/rack.mp4"
RACK_PREVIEW = ROOT / "demo/web/assets/pc-rack-preview.mp4"
LABELS = ("immature", "semi_ripe", "ripe")
COLORS = ((43, 135, 85), (239, 168, 45), (215, 61, 82))
NATIVE = (1920, 1080)


def load_sdk():
    """The vendor ledger uses absolute imports. Load one pinned package, also in spawned workers."""
    path = str(SDK_DIR)
    if path not in sys.path:
        sys.path.insert(0, path)
    import strawberry_sdk as sdk
    if (Path(sdk.__file__).resolve().parent != SDK_DIR / "strawberry_sdk"
            or sdk.__version__ != SDK_VERSION or not hasattr(sdk, "Playback")):
        raise RuntimeError("当前 F3 SDK 来源或版本不匹配，请使用项目独立环境启动。")
    return sdk


def local_environment():
    local = ROOT / "tmp/pc-runtime"
    for key, value in {"YOLO_OFFLINE": "true", "YOLO_AUTOINSTALL": "false",
                       "YOLO_CONFIG_DIR": str(local / "yolo"), "MPLCONFIGDIR": str(local / "mpl"),
                       "OMP_WAIT_POLICY": "PASSIVE", "KMP_BLOCKTIME": "0",
                       "OMP_NUM_THREADS": "4", "MKL_NUM_THREADS": "4"}.items():
        os.environ.setdefault(key, value)


@dataclass(frozen=True)
class Canvas:
    """Inverse mapping for explicitly requested non-native preview only."""
    width: int
    height: int

    @property
    def native(self):
        return (self.width, self.height) == NATIVE

    @property
    def rect(self):
        scale = min(1920 / self.width, 1080 / self.height)
        w, h = max(1, round(self.width * scale)), max(1, round(self.height * scale))
        return (1920 - w) // 2, (1080 - h) // 2, w, h

    def prepare(self, image):
        if self.native:
            return image
        import cv2
        left, top, w, h = self.rect
        resized = cv2.resize(image, (w, h), interpolation=cv2.INTER_AREA if w < self.width else cv2.INTER_LINEAR)
        return cv2.copyMakeBorder(resized, top, 1080-h-top, left, 1920-w-left,
                                  cv2.BORDER_CONSTANT, value=(114, 114, 114))

    def xy(self, x, y):
        left, top, w, h = self.rect
        return [min(self.width, max(0., (float(x)-left)*self.width/w)),
                min(self.height, max(0., (float(y)-top)*self.height/h))]

    def mask(self, obj):
        import cv2
        import numpy as np
        x, y, u, v = obj["roi"]
        mask = obj["mask"]
        if self.native:
            return [x, y, u, v], mask
        # Use the same global pixel grid for all instances. Only evaluate
        # the ROI, so a large portrait need not be allocated per detection.
        left, top, w, h = self.rect
        from math import ceil, floor
        a, b = map(floor, self.xy(x, y))
        c, d = map(ceil, self.xy(u, v))
        if a >= c or b >= d:
            return None
        sx, sy = w/self.width, h/self.height
        transform = np.float64([[sx, 0., (a+.5)*sx-.5+left-x], [0., sy, (b+.5)*sy-.5+top-y]])
        dest = cv2.warpAffine(mask.astype("uint8"), transform, (c-a,d-b),
                              flags=cv2.INTER_NEAREST | cv2.WARP_INVERSE_MAP)
        return ([a,b,c,d], dest.astype(bool)) if dest.any() else None


def frame_result(sdk, packet, image, canvas):
    """Only merged strong observations enter the per-frame fruit count."""
    import cv2
    import numpy as np
    objects, markers = [], []
    for item in packet["instances"]:
        if item["conf"] < .25:
            continue
        cls = item["class"]
        if cls not in (0, 1, 2):
            raise ValueError("SDK 返回了未知的成熟度类别")
        x, y, u, v = item["box"]
        box = canvas.xy(x, y) + canvas.xy(u, v)
        if box[0] >= box[2] or box[1] >= box[3]:
            continue
        mapped = canvas.mask(sdk.unpack_instance(item))
        if mapped is None:
            continue
        roi, mask = mapped
        bgra = np.zeros((*mask.shape, 4), np.uint8)
        bgra[mask] = (*reversed(COLORS[cls]), 255)
        ok, png = cv2.imencode(".png", bgra)
        if not ok:
            raise RuntimeError("分割掩膜编码失败")
        geometry = sdk.geometry(mask)
        measures = [dict(name="mask_area", value=int(geometry["area"]), unit="px²", method="mask_pixel_count")]
        for key, name in (("rect_w", "短轴"), ("rect_l", "长轴")):
            if key in geometry:
                measures.append(dict(name=name, value=round(float(geometry[key]), 2),
                                     unit="px", method="SDK 可见掩膜最小外接矩形"))
        objects.append(dict(id=item["id"], label="strawberry", bbox_xyxy=box, confidence=item["conf"],
                            maturity=dict(label=LABELS[cls], confidence=item["conf"]),
                            mask=dict(roi=roi, png_base64=base64.b64encode(png).decode("ascii")), measurements=measures))
    if canvas.native and "strong_counts" in packet:
        counts = [sum(o["maturity"]["label"] == label for o in objects) for label in LABELS]
        if counts != packet["strong_counts"]:
            raise ValueError("SDK 强观测与显示数量不一致，已停止输出")
    for m in sdk.markers(image):
        corners = [canvas.xy(m[f"x{i}"], m[f"y{i}"]) for i in range(4)]
        if not (0 < canvas.xy(m["x"], m["y"])[0] < canvas.width and
                0 < canvas.xy(m["x"], m["y"])[1] < canvas.height):
            continue
        markers.append(dict(dictionary="DICT_4X4_50", marker_id_candidate=m["id"], corners=corners, status="decoded_unverified"))
    warnings = ["F3 双窗合并后仅显示分数 ≥ 0.25 的实例。青果含白果，转色果含半红果。类别分数与检测分数同源。",
                "码牌为正向及镜像解码候选，未确认身份。帧内编号不跨帧复用。"]
    if not canvas.native:
        warnings.insert(0, f"兼容预览：{canvas.width}×{canvas.height} 等比适配到 1920×1080，坐标映回原图。非原生输入，精度未验证。")
    return dict(status="ok", objects=objects, markers=markers, warnings=warnings)


class PCAdapter:
    def __init__(self, config):
        local_environment()
        try:
            sdk = load_sdk()
            from importlib.util import find_spec
            for module in ("torch", "torchvision", "ultralytics"):
                if not find_spec(module):
                    raise ImportError(module)
        except (ImportError, OSError, AttributeError) as exc:
            raise RuntimeError(f"PC 模型环境不可用（{exc}），请用 demo 的独立环境启动。") from exc
        self.sdk = sdk
        self.device, self.engine = str(config.get("device", "auto")), config.get("engine", "auto")
        self.session = sdk.Session(device=self.device, engine=self.engine, model=config.get("model"))
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="strawberry")
        self.cache = OrderedDict()
        self.cache_bytes = self.loads = 0
        self.runtime = {"stage": "idle"}
        self.sample_files = [dict(size=p.stat().st_size, sha256=hashlib.sha256(p.read_bytes()).hexdigest())
                             for p in (RACK, RACK_PREVIEW) if p.is_file()]
        version = self.session.release
        package = json.loads((SDK_DIR / "VERSION.json").read_text(encoding="utf-8"))
        if (package["version"] != sdk.__version__ or package["extended_schema"] != 2
                or (not config.get("model") and package["model"]["sha256"] != version["sha256"])):
            raise RuntimeError("F3 交付清单与默认权重或正式回放版本不一致")
        contract = version["contract"]
        if (contract["api"] != "pc-sdk-1" or tuple(contract["classes"]) != LABELS or
                contract["protocol"]["strong"] != .25):
            raise ValueError("此 PC SDK 版本的类别或显示阈值不兼容。")
        self.metadata = dict(name="草莓 PC · " + version["id"], version=sdk.__version__,
                             description="F3 最终版 · 逐果正式编号与事件复核 · YOLO26s-seg 原彩双窗 · 强观测 ≥ 0.25。整段巡检另做追踪、归并与条件估重。",
                             capabilities=dict(detection=True, segmentation=True, maturity=True, pixel_size=True,
                                               physical_size=False, markers=True),
                             ready=False, profile="pc-sdk-1", model_sha256=version["sha256"],
                             readiness_note="权重校验通过，首次分析时加载。",
                             input_constraint="原生 1920×1080，完整巡检要求无旋转、30 fps。其他分辨率仅可选等比预览。",
                             maturity_classes=list(LABELS), instance_ids="frame_local")

    def predict(self, image_bytes, context):
        import cv2
        import numpy as np
        canvas = Canvas(context["width"], context["height"])
        if not canvas.native and context.get("pc_fit") is not True:
            raise ValueError("PC SDK 要求原生 1920×1080。可选择等比适配预览，或换用原始 1080p 素材。")
        key = (self.session.release["sha256"], self.device, self.engine, canvas, hashlib.sha256(image_bytes).digest())
        if key in self.cache:
            self.cache.move_to_end(key)
            self.signal("idle")
            return dict(self.cache[key][0], performance=dict(cache_hit=True, forwards=0, loads=self.loads))
        self.signal("decoding")
        try:
            result = self.pool.submit(self._execute, image_bytes, canvas).result()
            size = len(json.dumps(result, separators=(",", ":")))
            if size < 16*1024**2:
                self.cache[key] = result, size
                self.cache_bytes += size
                while self.cache_bytes > 48*1024**2 or len(self.cache) > 64:
                    self.cache_bytes -= self.cache.popitem(last=False)[1][1]
            return result
        finally:
            self.signal("idle")

    def signal(self, stage, count=None):
        self.runtime = dict(stage=stage, loads=self.loads, ready=self.session.net is not None)

    def shutdown(self):
        self.pool.shutdown(wait=False, cancel_futures=True)

    def _execute(self, image_bytes, canvas):
        import cv2
        import numpy as np
        start = perf_counter()
        image = cv2.imdecode(np.frombuffer(image_bytes, np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        if image is None or image.shape[:2] != (canvas.height, canvas.width):
            raise ValueError("无法解码输入或画面尺寸不一致")
        decoded = perf_counter()
        image = canvas.prepare(image)
        prepared = perf_counter()
        # Browser samples and RTSP snapshots may be seconds apart. Do not
        # pretend they form a continuous stream by assigning online track IDs.
        cold = self.session.net is None
        self.signal("initializing" if cold else "processing")
        with SDKMeter(self.sdk, self.signal) as meter:
            if not cold and self.session.net.device == "cpu":
                meter.cpu = True
                meter.predictor = type(self.session.net.net.model)
                meter.observe_predictor()
            packet = self.session.predict(image)
        predicted = perf_counter()
        self.loads += int(cold)
        self.signal("postprocessing")
        result = frame_result(self.sdk, packet, image, canvas)
        net = self.session.net
        stats = meter.metrics()
        stats.update(cache_hit=False, cold=cold, loads=self.loads, engine=net.mode, precision=net.info["precision"],
                     device=net.info.get("gpu") or "CPU", torch_threads=net.torch.get_num_threads(),
                     decode_ms=round((decoded-start)*1000,2), fit_ms=round((prepared-decoded)*1000,2),
                     predict_ms=round((predicted-prepared)*1000,2),
                     output_ms=round((perf_counter()-predicted)*1000,2))
        if cold:
            stats.update(load_ms=round(net.info["load_s"]*1000,2), warm_ms=round(net.info["warm_s"]*1000,2))
        result["performance"] = stats
        self.metadata.update(ready=True, readiness_note=f"已加载 · {packet['engine']} / {packet['precision']}")
        return result


def create_adapter(config):
    return PCAdapter(config)
