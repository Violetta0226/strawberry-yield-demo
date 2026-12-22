"""Reuse the existing candidate detector; never turn markers into fruit instances."""
from pathlib import Path
import sys

from demo.contracts import CAPABILITIES


class ArucoAdapter:
    def __init__(self, config):
        root = Path(__file__).resolve().parents[2]
        local_packages = root / "data" / ".runtime" / "packages"
        if local_packages.is_dir():
            sys.path.append(str(local_packages))
        try:
            from scripts import video_pipeline
        except (ImportError, AttributeError) as exc:
            raise RuntimeError("ArUco 依赖不可用。请用兼容 Python 安装 demo/requirements-aruco.txt，或以 --adapter none 运行输入预览。") from exc
        self.pipeline = video_pipeline
        self.cv2, self.np = video_pipeline.cv2, video_pipeline.np
        self.dictionary = config.get("dictionary", "DICT_4X4_50")
        if not isinstance(self.dictionary, str) or not self.dictionary.startswith("DICT_") or not hasattr(self.cv2.aruco, self.dictionary):
            raise ValueError("ArUco dictionary 无效")
        self.transform = config.get("detection_transform", "mirror_h")
        if self.transform not in ("native", "mirror_h"):
            raise ValueError("detection_transform 必须是 native 或 mirror_h")
        self.detector = video_pipeline.make_detector(self.dictionary)
        self.clahe = self.cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        self.metadata = {
            "name": "现有 ArUco 码牌候选流程", "version": "video_pipeline/1.1",
            "description": f"复用 scripts/video_pipeline.py；{self.dictionary}，{self.transform} 仅用于识码，坐标映回输入帧。不是草莓模型。",
            "capabilities": {**dict.fromkeys(CAPABILITIES, False), "markers": True}, "ready": True,
        }

    def predict(self, image_bytes, context):
        cv2, np = self.cv2, self.np
        image = cv2.imdecode(np.frombuffer(image_bytes, np.uint8), cv2.IMREAD_COLOR)
        if image is None or image.shape[:2] != (context["height"], context["width"]):
            raise ValueError("图像解码失败或尺寸不一致")
        if self.transform == "mirror_h":
            image = cv2.flip(image, 1)
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        hits, _, _ = self.pipeline.detect_family(self.dictionary, self.detector, gray, self.clahe.apply(gray))
        markers = []
        for hit in hits:
            corners = np.array(hit["corners"], dtype=float)
            if self.transform == "mirror_h":
                corners[:, 0] = context["width"] - 1 - corners[:, 0]
            corners[:, 0] = np.clip(corners[:, 0], 0, context["width"] - 1)
            corners[:, 1] = np.clip(corners[:, 1], 0, context["height"] - 1)
            markers.append({"dictionary": self.dictionary, "marker_id_candidate": hit["marker_id_candidate"],
                            "corners": corners.tolist(), "status": "decoded_unverified"})
        return {"status": "ok", "objects": [], "markers": markers,
                "warnings": ["仅识别码牌候选，尚未验证物理身份；码牌数不是草莓数。未运行草莓检测、成熟度或尺寸推理。"]}


def create_adapter(config):
    return ArucoAdapter(config)
