"""F3 schema 2. Read and publish one source-bound Playback snapshot per request."""
from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import re
from pathlib import Path
import tempfile

from demo.adapters.pc_sdk import RACK, RACK_PREVIEW, Canvas, NATIVE, frame_result
from demo.contracts import metadata, validate_result

FILES = ("result.json", "entities.csv", "daily.csv", "fruit_probability.csv",
         "events.csv", "map.csv", "timeline.csv", "manifest.json")
EVENT_ACTIONS = {"defer", "keep", "raise", "ignore", "reopen"}


class SnapshotConflict(ValueError):
    """The browser must reload all derived values together."""


def verify_identity(book, token, *, retry=False):
    if not isinstance(token, dict) or set(token) != {"job", "video", "rev"}:
        raise SnapshotConflict("缺少正式回放标识，请刷新巡检版本。")
    expected = book.identity()
    if (type(token["rev"]) is not int or token["rev"] < 0 or
            any(token[k] != expected[k] for k in ("job", "video")) or
            token["rev"] > expected["rev"] or (not retry and token["rev"] != expected["rev"])):
        raise SnapshotConflict("任务、视频或版本已改变，请刷新巡检版本。")


def associations(book, index):
    frame = book.formal(**book.identity(), frame=index, pending=True)
    return {o["id"]: {key: o[key] for key in ("k", "T", "uid", "official", "final_class", "weak")}
            for o in frame["objects"]}


def checked_home(data, home):
    """Audit the SDK's totals against its own included entities, never against detections."""
    rows = [e for e in data["entities"] if e["included"]]
    ids = {e["uid"] for e in rows}
    numbers = {e["official"] for e in rows}
    classes = [sum(e["cls"] == c for e in rows) for c in range(3)]
    unknown = len(rows) - sum(classes)
    if (len(ids) != len(rows) or len(numbers) != len(rows) or None in numbers or
            any(s["n"] != len(rows) or s["classes"] != classes or s["unknown"] != unknown
                for s in (data, home))):
        raise SnapshotConflict("正式果号、分级与巡检汇总不一致，请核对底稿。")
    return home


def snapshot(book, folder):
    # export() seals the exact SDK result and verifies an already published manifest.
    dest = book.export()
    data = json.loads((dest/"result.json").read_text(encoding="utf-8"))
    identity = book.identity()
    if any(data[k] != identity[k] for k in identity):
        raise SnapshotConflict("导出快照不匹配。")
    checked_home(data, data["home"])
    indices = sorted(int(p.stem) for p in folder.glob("*.json")
                     if p.stem.isdecimal() and p.with_suffix(".png").is_file())
    data.update(identity=identity, can_undo=bool(book.state["history"]),
                formal_links={str(i): associations(book, i) for i in indices})
    return data


def submit(book, folder, payload, checked_revision):
    if not isinstance(payload, dict) or not isinstance(payload.get("op"), dict):
        raise ValueError("缺少复核操作")
    token = payload.get("identity")
    preview = payload.get("preview", False)
    request = payload.get("request")
    if type(preview) is not bool or not isinstance(request, str) or not re.fullmatch("[a-zA-Z0-9_-]{8,80}",request):
        raise ValueError("请提供有效的复核请求号")
    # The SDK recognises a repeated request before rejecting a stale write.
    verify_identity(book, token, retry=not preview)
    if payload.get("key") != book.result["key"] or payload.get("rev") != token["rev"]:
        raise SnapshotConflict("底稿或版本不一致。")
    op = payload["op"]
    if op.get("action") in EVENT_ACTIONS:
        if set(op) != {"action","rid"} or not isinstance(op.get("rid"),str) or not re.fullmatch(r"R\d{2,12}", op["rid"]):
            raise ValueError("请检查事件编号")
    else:
        op = checked_revision(payload)["op"]
        if op["action"] == "class" and op["value"] not in (0,1,2):
            raise ValueError("无效的成熟度类别")
    try:
        change = book.submit(op, request, **token, preview=preview)
    except ValueError as exc:
        if "刷新" in str(exc) or "请求号已使用" in str(exc):
            raise SnapshotConflict(str(exc)) from exc
        raise
    except (KeyError, IndexError, StopIteration) as exc:
        raise ValueError("当前版本找不到对应的实体或事件。") from exc
    if preview:
        return dict(change, sum_g=change["g"])
    return dict(snapshot(book,folder), receipt=change)


def find(book, payload):
    verify_identity(book, payload.get("identity"))
    number = payload.get("number")
    if type(number) is not int or number < 1:
        raise ValueError("请输入有效的正式果号")
    try:
        hit = book.find(number)
    except (KeyError, StopIteration) as exc:
        raise ValueError("本版本没有该正式果号，请核对纳入状态。") from exc
    return dict(identity=book.identity(), uid=hit["entity"]["uid"], official=hit["entity"]["official"],
                frames=hit["frames"], events=hit["events"])


@contextmanager
def original(book, folder, stream, size):
    """The original user clip is transient. Never accept a file path from the browser."""
    if not size:
        for clip in (RACK, RACK_PREVIEW):
            if clip.is_file() and book.identity()["video"] == book_sha(clip):
                yield clip
                return
        raise ValueError("需要本次巡检的原片。")
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        path = Path(tmp)/"source.mp4"
        digest = hashlib.sha256()
        with path.open("xb") as out:
            while size:
                chunk = stream.read(min(size, 1024**2))
                if not chunk:
                    raise ValueError("原片未完整传输")
                out.write(chunk)
                digest.update(chunk)
                size -= len(chunk)
        if digest.hexdigest() != book.identity()["video"]:
            raise SnapshotConflict("本地素材与巡检原片不同，请重新载入。")
        yield path


def book_sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()


def original_image(clip, stamp):
    """Seek to the preceding keyframe. Accept only the indexed integer PTS/time base pair."""
    import av
    with av.open(str(clip)) as media:
        stream = media.streams.video[0]
        if str(stream.time_base) != stamp["time_base"]:
            raise ValueError("视频时间基不一致")
        media.seek(stamp["pts"], stream=stream, backward=True)
        for frame in media.decode(stream):
            if frame.pts == stamp["pts"] and str(frame.time_base) == stamp["time_base"]:
                return frame.to_ndarray(format="bgr24")
            if frame.pts is not None and frame.pts > stamp["pts"]:
                break
    raise ValueError("无法定位原始时间戳，未显示其他帧。")


def observation(book, adapter, folder, token, index, stream, size):
    """Add a requested frame to the existing review rail, without another inference."""
    import cv2
    verify_identity(book,token)
    if not 0 <= index < len(book.timeline):
        raise ValueError("超出原片帧范围")
    stamp = book.timeline[index]
    png_file, data_file = folder/f"{index}.png", folder/f"{index}.json"
    if not png_file.exists() or not data_file.exists():
        with original(book, folder, stream, size) as clip:
            image = original_image(clip,stamp)
        ok,png = cv2.imencode(".png",image,[cv2.IMWRITE_PNG_COMPRESSION,1])
        if not ok:
            raise ValueError("原始画面编码失败")
        raw = dict(instances=list(book.members[index].values()))
        info = metadata({**adapter.metadata, "ready":True, "readiness_note":"正式回放",
                         "instance_ids":"frame_local_with_inspection_links"})
        template = json.loads((folder/"0.json").read_text(encoding="utf-8"))["context"]
        context = dict(template,frame_index=index,frame_index_kind="source_frame_index",
                       source_frame_index=index,timestamp_s=stamp["source_s"],pts=stamp["pts"],
                       time_base=stamp["time_base"],input_sha256=hashlib.sha256(png).hexdigest())
        data = validate_result(frame_result(adapter.sdk,raw,image,Canvas(*NATIVE)),info,context)
        measured = {u["k"] for u in book.data["units"] if any(p[0]==index for p in u["px"])}
        links = {o["id"]:dict(k=o["k"],public=o["public"],usable_ruler=o["k"] in measured)
                 for o in book.data["frames"][index] if not o["weak"]}
        data.update(adapter=info,context=context,sdk_links=links,duration_ms=None)
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            temp = Path(tmp)
            (temp/"image").write_bytes(png.tobytes())
            (temp/"data").write_text(json.dumps(data,ensure_ascii=False,allow_nan=False),encoding="utf-8")
            (temp/"image").replace(png_file)
            (temp/"data").replace(data_file)
    else:
        data=json.loads(data_file.read_text(encoding="utf-8"))
    if data["context"]["pts"] != stamp["pts"] or data["context"]["time_base"] != stamp["time_base"]:
        raise SnapshotConflict("缓存原帧与回放索引不一致")
    return dict(identity=book.identity(),record=data,links=associations(book,index))
