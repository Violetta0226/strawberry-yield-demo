"""Explicitly synthetic adapter for local UI interaction checks only.

Never use as a production adapter or as enterprise detection evidence. It only
responds to the named synthetic geometry fixture, not to the project video.
"""


class GeometryFixtureAdapter:
    metadata = {
        "name": "TEST ONLY · UI 几何点击测试（非草莓推理）",
        "version": "ui-selection-fixture-1",
        "description": "合成几何测试图及固定模拟字段，仅用于验证点击、对象详情与复核。",
        "capabilities": {
            "detection": True, "segmentation": True, "maturity": True,
            "pixel_size": True, "physical_size": True, "markers": False,
        },
        "ready": True,
        "instance_ids": "frame_only",
    }

    def predict(self, image_bytes, context):
        if (context.get("source_name"), context.get("width"), context.get("height")) != ("ui-selection-test.png", 640, 360):
            return {"status": "unavailable", "objects": [], "markers": [],
                    "warnings": ["TEST ONLY：只接受明确命名的合成几何测试图，未对真实视频运行推理。"]}
        return {"status": "ok", "objects": [
            {"id": "fixture-A", "label": "strawberry", "confidence": .82,
             "bbox_xyxy": [95, 90, 265, 280],
             "polygon": [[180, 90], [265, 155], [225, 245], [180, 280], [135, 245], [95, 155]],
             "maturity": {"label": "ripe", "confidence": .91},
             "measurements": [{"name": "mask_area", "value": 1234, "unit": "px²", "method": "合成测试字段"},
                              {"name": "length", "value": 31, "unit": "mm", "method": "合成测试字段", "calibration_reference": "仅测试标定"}]},
            {"id": "fixture-B", "label": "strawberry", "confidence": .75,
             "bbox_xyxy": [380, 120, 520, 270],
             "polygon": [[390, 120], [510, 120], [520, 190], [450, 270], [380, 190]],
             "maturity": {"label": "immature", "confidence": .86}, "measurements": []}
        ], "markers": [], "warnings": ["TEST ONLY：合成几何与字段，不是真实草莓检测/测量。"]}


def create_adapter(config):
    return GeometryFixtureAdapter()
