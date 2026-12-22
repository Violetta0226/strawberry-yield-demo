from demo.contracts import CAPABILITIES


class UnconfiguredAdapter:
    metadata = {
        "name": "未接入推理模型", "version": "1", "description": "输入与抽帧流程可运行；没有生成任何草莓推理结果。",
        "capabilities": dict.fromkeys(CAPABILITIES, False), "ready": False,
    }

    def predict(self, image_bytes, context):
        return {"status": "unavailable", "objects": [], "markers": [],
                "warnings": ["未接入草莓模型。空结果表示不可用，不表示未检出或草莓数量为 0。"]}


def create_adapter(config):
    return UnconfiguredAdapter()
