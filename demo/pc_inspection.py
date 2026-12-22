"""Local PC SDK jobs. Only original MP4 bytes or the bundled SDK test clip."""
from __future__ import annotations

import csv
from datetime import date
import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid

from demo.adapters.pc_sdk import ROOT, RACK, RACK_PREVIEW, Canvas, NATIVE, frame_result
from demo.contracts import metadata, validate_result
from demo import pc_playback as playback

MAX_UPLOAD = 1024**3
EXPORTS = ("result.json", "entities.csv", "daily.csv", "fruit_probability.csv")


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def save(path, document):
    path.write_text(json.dumps(document, ensure_ascii=False, allow_nan=False, default=lambda v: v.item()), encoding="utf-8")


def video_info(path):
    import av
    with path.open("rb") as stream:
        if stream.read(12)[4:8] != b"ftyp":
            raise ValueError("完整巡检只接收本地 MP4 原片")
        stream.seek(0)
        try:
            with av.open(stream, format="mov") as media:
                video = media.streams.video[0]
                if (video.width, video.height) != NATIVE:
                    raise ValueError("完整巡检要求原生 1920×1080 横屏，其他规格可用抽帧预览。")
                if not video.average_rate or abs(float(video.average_rate)-30) > .05:
                    raise ValueError("完整巡检要求 30 fps，请使用原片或切换到抽帧预览。")
                first = next(media.decode(video=0), None)
                if first is None or first.pts is None or getattr(first, "rotation", 0) % 360:
                    raise ValueError("需要无旋转、具有时间戳的原始横屏视频。")
                return int(video.frames or 0)
        except (av.error.FFmpegError, IndexError) as exc:
            raise ValueError("MP4 没有可读取的视频轨道。") from exc


def keyframes(total, entities):
    chosen = {round(i*(total-1)/6) for i in range(7)}
    for entity in entities:
        if len(chosen) >= 16:
            break
        chosen.add(entity["best"])
    return sorted(chosen)


def make_observations(adapter, folder, source, synthetic, cancel=None, announce=None):
    """Recover exact original frames, never re-infer or use browser seeks for the offline IDs."""
    import cv2
    run = folder / "run"
    complete = read(run / "analysis/complete.json")
    with adapter.sdk.Playback(run) as book:
        result = book.result
        token = book.identity()
        home = playback.checked_home(result, book.home())
        # Prioritise the SDK's evidence images while the original is still available.
        evidence = [shot["frame"] for level in ("priority", "optional") for event in book.events.values()
                    if event["level"] == level for shot in event["shots"]]
        book.export()
    if result["video"] != complete["spec"]["video"] or result["model"] != adapter.metadata["model_sha256"]:
        raise ValueError("巡检视频或模型摘要不一致。")
    if announce:
        announce(home["n"])
    auto = read(run / "auto.json")
    frames = keyframes(complete["frames"], result["entities"])
    measurable = {u["k"]: {p[0] for p in u["px"]} for u in auto["units"]}
    for e in result["entities"]:
        if len(frames) >= 16:
            break
        eligible = set().union(*(measurable[k] for k in e["members"]))
        if eligible and eligible.isdisjoint(frames):
            frames.append(min(eligible, key=lambda n: (abs(n-e["best"]), n)))
    for frame in evidence:
        if len(frames) >= 16:
            break
        if frame not in frames:
            frames.append(frame)
    frames.sort()
    info = metadata({**adapter.metadata, "ready": True, "readiness_note": "本次完整巡检已完成",
                     "instance_ids": "frame_local_with_inspection_links"})
    with (run / "analysis/timings.csv").open(encoding="utf-8-sig") as times:
        timings = {}
        decode_s = sdk_s = 0.
        for row in csv.DictReader(times):
            decode_s += float(row["decoded"]) - float(row["decode_start"])
            sdk_s += float(row["pred"])
            if int(row["frame"]) in frames:
                timings[int(row["frame"])] = float(row["pred"])
    with gzip.open(run / "analysis/raw.jsonl.gz") as raw:
        records = {}
        counts = [0,0,0]
        for i, line in enumerate(raw):
            if cancel and cancel.is_set():
                raise InterruptedError("已停止整理")
            packet = json.loads(line)
            if packet["frame"] != i:
                raise ValueError("巡检底稿帧序不一致")
            for obj in packet["instances"]:
                if obj["conf"] >= .25:
                    counts[obj["class"]] += 1
            if i in frames:
                records[i] = packet
        if i + 1 != complete["frames"]:
            raise ValueError("巡检底稿帧数不一致")
    stats = read(folder/"metrics.json") if (folder/"metrics.json").exists() else {}
    stats.update(instances=sum(counts), observations=counts, video_decode_ms=round(1000*decode_s,2),
                 predict_pipeline_ms=round(1000*sdk_s,2), load_ms=round(complete["inference"]["load_s"]*1000,2),
                 warm_ms=round(complete["inference"]["warm_s"]*1000,2),
                 group_ms=round(1000*(complete["wall_s"]-complete["predictions_s"]),2))
    for row, image in adapter.sdk.engine.frames(source):
        if cancel and cancel.is_set():
            raise InterruptedError("已停止整理")
        i = row["frame"]
        if i not in records:
            continue
        packet = records[i]
        if packet["frame"] != i or packet["pts"] != row["pts"] or packet["time_base"] != row["time_base"]:
            raise ValueError("模型输出与解码帧的时间戳不一致")
        ok, png = cv2.imencode(".png", image, [cv2.IMWRITE_PNG_COMPRESSION, 1])
        if not ok:
            raise ValueError("巡检关键帧编码失败")
        (folder / f"{i}.png").write_bytes(png.tobytes())
        context = dict(width=1920, height=1080, source_kind="video", frame_index=frames.index(i),
                       source_name="SDK 合成短片" if synthetic else "本地巡检原片", source_frame_index=i,
                       timestamp_s=row["source_s"], timestamp_kind="source_pts", pts=row["pts"],
                       time_base=row["time_base"], coordinate_space="sdk_decoded_frame",
                       frame_index_kind="keyframe_ordinal", input_sha256=hashlib.sha256(png).hexdigest())
        data = validate_result(frame_result(adapter.sdk, packet, image, Canvas(*NATIVE)), info, context)
        links = {o["id"]: dict(k=o["k"], public=o["public"], usable_ruler=i in measurable.get(o["k"], ()))
                 for o in auto["frames"][i] if not o["weak"]}
        data.update(adapter=info, context=context, sdk_links=links,
                    duration_ms=None if complete["hits"] else round(timings[i]*1000, 2))
        save(folder / f"{i}.json", data)
    if any(not (folder/f"{i}.json").is_file() for i in frames):
        raise ValueError("未取齐巡检关键帧")
    return dict(schema=2, branch=token["job"], sdk_version=adapter.sdk.__version__, frames=frames, stats=stats, total=complete["frames"], fps=complete["fps"], synthetic=synthetic,
                inference=complete["inference"], duration_s=complete["wall_s"])


def checked_revision(payload):
    if not isinstance(payload, dict) or type(payload.get("rev")) is not int or not isinstance(payload.get("key"), str):
        raise ValueError("缺少当前底稿和修订版本")
    op = payload.get("op")
    if not isinstance(op, dict) or op.get("action") not in ("class", "restore", "exclude", "undo", "side", "merge", "unmerge", "split", "ruler", "auto"):
        raise ValueError("不支持的巡检操作")
    action = op["action"]
    fields = {"class": ("value",), "merge": ("other",), "split": ("frame",), "side": ("mm",),
              "ruler": ("frame", "points", "mm", "segment")}
    keys = {"action", "reason", *fields.get(action, ())}
    if action not in ("undo", "side", "auto"):
        keys.add("uid")
    if set(op) - keys or not isinstance(op.get("reason", ""), str) or len(op.get("reason", "")) > 500:
        raise ValueError("巡检操作参数不完整或备注过长")
    for key in keys & {"uid", "other", "frame", "value"}:
        if type(op.get(key)) is not int or op[key] < 0:
            raise ValueError("请检查实体、帧号及类别")
    if "mm" in keys and (type(op.get("mm")) not in (int, float) or not 0 < op["mm"] <= 5000):
        raise ValueError("请填写有效长度（毫米）")
    if action == "ruler":
        points = op.get("points")
        if (not isinstance(points, list) or len(points) != 2 or type(op.get("segment", False)) is not bool
                or not all(isinstance(p, list) and len(p) == 2 and
                           all(type(v) in (int, float) and 0 <= v < limit for v, limit in zip(p, NATIVE))
                           for p in points)):
            raise ValueError("标尺需要原片内两个端点")
    return dict(op=op, key=payload["key"], rev=payload["rev"], preview=payload.get("preview") is True)


def manual_estimate(sdk, data):
    if not isinstance(data, dict) or data.get("complete") is not True:
        raise ValueError("仅可使用同一完整果实的实测短轴和长轴。")
    w, length = data.get("short_mm"), data.get("long_mm")
    if not all(type(v) in (int, float) and 0 < v <= 1000 and math.isfinite(v) for v in (w, length)) or w > length:
        raise ValueError("短轴、长轴必须是正数，且短轴不大于长轴。单位为毫米。")
    return sdk.estimate(w, length, source="manual", complete=True, immature=data.get("immature") is True)


class Inspections:
    """One isolated offline writer. A random opaque ID scopes every read and change."""
    def __init__(self, adapter, lock, root=ROOT / "outputs/pc_sdk"):
        self.adapter, self.lock, self.root = adapter, lock, root
        self.cached = {}
        self.active = None
        self.cancel = threading.Event()
        self.writer = threading.Lock()

    def start(self, stream, size, synthetic=False, day=None):
        if day:
            try:
                day = date.fromisoformat(day).isoformat()
                if int(day[:4]) >= 9999:
                    raise ValueError()
            except ValueError as exc:
                raise ValueError("请检查巡检日期。") from exc
        if not self.lock.acquire(blocking=False):
            raise BlockingIOError("模型正在工作，请等待当前任务结束。")
        job = uuid.uuid4().hex
        folder = self.root / job
        try:
            folder.mkdir(parents=True)
            source = RACK if synthetic else folder / "input.mp4"
            if not synthetic:
                with source.open("xb") as out:
                    while size:
                        data = stream.read(min(size, 1024*1024))
                        if not data:
                            raise ValueError("视频上传不完整")
                        out.write(data)
                        size -= len(data)
            total = video_info(source)
            if not synthetic:
                for sample in (RACK, RACK_PREVIEW):
                    if sample.exists() and source.stat().st_size == sample.stat().st_size and source.read_bytes() == sample.read_bytes():
                        synthetic = True
                        day = None
                        break
            digest = self.adapter.sdk.engine.sha(source)
            token = (digest, self.adapter.session.release["sha256"], self.adapter.device, self.adapter.engine, day, synthetic)
            previous = self.cached.get(token)
            if previous:
                with self.writer:
                    try:
                        old = self.root / previous
                        manifest = read(old/"ready.json")
                        current = read(old/"run/journal.json")
                        usable = (current["rev"] == 0 and (old/"run/exports/r0000/result.json").is_file()
                                  and all((old/f"{n}.{ext}").is_file() for n in manifest["frames"] for ext in ("png","json")))
                        if usable and manifest.get("schema") == 2:
                            with self.adapter.sdk.Playback(old/"run") as book:
                                usable = (book.rev == 0 and book.job == manifest["branch"]
                                          and book.identity()["video"] == digest
                                          and manifest["sdk_version"] == self.adapter.sdk.__version__)
                    except (OSError, ValueError, KeyError):
                        usable = False
                if usable:
                    (folder / "input.mp4").unlink(missing_ok=True)
                    folder.rmdir()
                    self.lock.release()
                    return dict(id=previous, total=total, cache_hit=True)
            if shutil.disk_usage(folder).free < 256*1024**2 + total*640*1024:
                raise ValueError("可用空间不足，请使用更短的巡检视频。")
            self.cancel.clear()
            self.active = dict(id=job, phase="loading", total=total, synthetic=synthetic, started=time.monotonic())
            self.worker = threading.Thread(target=self._run, args=(folder, source, synthetic, day, token), daemon=True)
            self.worker.start()
            return dict(id=job, total=total, cache_hit=False)
        except Exception:
            self.active = None
            (folder / "input.mp4").unlink(missing_ok=True)
            self.lock.release()
            raise

    def _run(self, folder, source, synthetic, day, token):
        run = folder / "run"
        log = folder / "analysis.log"
        args = [sys.executable, "-u", "-X", "utf8", "-m", "demo.pc_worker", str(source), str(run),
                self.adapter.session.release["id"], self.adapter.device, self.adapter.engine, day or ""]
        try:
            with log.open("wb") as logs, subprocess.Popen(args, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=logs,
                    stderr=subprocess.STDOUT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as proc:
                while proc.poll() is None:
                    if self.cancel.wait(.35) and proc.poll() is None:
                        import psutil
                        # The SDK also starts an ordered CPU worker. Stop only our process tree.
                        try:
                            parent = psutil.Process(proc.pid)
                            children = parent.children(recursive=True)
                            parent.terminate()
                            for child in children:
                                if child.is_running():
                                    child.terminate()
                        except psutil.NoSuchProcess:
                            pass
                        break
            if self.cancel.is_set():
                raise InterruptedError("巡检已取消")
            if proc.returncode:
                lines = log.read_text(encoding="utf-8", errors="replace").strip().splitlines()
                cause = lines[-1][:200] if lines else "模型工作进程异常退出"
                raise RuntimeError(f"巡检停止，{cause}。详见本地任务目录 analysis.log")
            self.active["phase"] = "indexing"
            index_start = time.monotonic()
            info = make_observations(self.adapter, folder, source, synthetic, self.cancel,
                                     lambda n: self.active.update(confirmed=n))
            info["stats"]["index_ms"] = round(1000 * (time.monotonic()-index_start), 2)
            info["elapsed_s"] = round(time.monotonic()-self.active["started"], 3)
            save(folder / "ready.json", info)
            if len(self.cached) >= 32:
                self.cached.pop(next(iter(self.cached)))
            self.cached[token] = folder.name
        except Exception as exc:
            save(folder / "error.json", dict(phase="cancelled" if isinstance(exc, InterruptedError) else "error",
                                           error=str(exc)[:500]))
        finally:
            self.active = None
            try:
                (folder / "input.mp4").unlink(missing_ok=True)
            finally:
                self.lock.release()

    def status(self, job):
        folder = self.root / job
        active = self.active
        if active and active["id"] == job:
            status = {**active, "elapsed_s": round(time.monotonic()-active["started"], 1), "processed": 0}
            status.pop("started")
            try:
                live = read(folder/"live.json")
                status["processed"] = live["processed"]
                status["stage"] = live["phase"]
                if "last_frame" in live:
                    status["last_frame"] = live["last_frame"]
                if active["phase"] != "indexing":
                    status["phase"] = live["phase"]
            except (OSError, ValueError):
                pass
            analysis = folder / "run/analysis"
            if (analysis / "progress.json").is_file():
                progress = read(analysis / "progress.json")
                done = progress.get("frames", progress.get("frame", -1)+1)
                work = next(analysis.glob("work/*/progress.json"), None)
                if work:
                    done = max(done, read(work).get("frames", 0))
                done = max(status["processed"], done)
                status.update(processed=done, phase="indexing" if active["phase"] == "indexing" else
                              "grouping" if done and done == active["total"] else "processing")
            if status["processed"] and status["processed"] == active["total"] and active["phase"] != "indexing":
                status["phase"] = "grouping"
            return status
        if (folder / "error.json").is_file():
            return read(folder / "error.json")
        if not (folder / "ready.json").is_file():
            raise FileNotFoundError()
        info = read(folder / "ready.json")
        run = folder / "run"
        with self.writer:
            if info.get("schema") == 2:
                with self.adapter.sdk.Playback(run) as book:
                    if book.job != info["branch"] or len(book.timeline) != info["total"]:
                        raise playback.SnapshotConflict("底稿分支或时间轴已改变，请用原片重新巡检。")
                    result = playback.snapshot(book, folder)
                    info["timeline"] = book.timeline
            else:
                rev = read(run / "journal.json")["rev"]
                result = read(run / f"exports/r{rev:04d}/result.json")
        return dict(id=job, phase="done", **info, result=result)

    def revise(self, job, payload):
        folder = self.root / job
        if read(folder/"ready.json").get("schema") == 2:
            with self.writer, self.adapter.sdk.Playback(folder/"run") as book:
                return playback.submit(book,folder,payload,checked_revision)
        params = checked_revision(payload)
        run = folder / "run"
        with self.writer:
            try:
                result = self.adapter.sdk.revise(run, **params)
                if not params["preview"]:
                    result = self.adapter.sdk.export(run)
                return json.loads(json.dumps(result, allow_nan=False, default=lambda v: v.item()))
            except (KeyError, TypeError, StopIteration) as exc:
                raise ValueError("无法修订，请核对实体及操作参数。") from exc


def handle_inspection(handler, path):
    """Never accept a filesystem path, model name, URL or shell args from the browser."""
    jobs = handler.server.inspections
    post = handler.command == "POST"
    try:
        if jobs is None:
            raise FileNotFoundError()
        if not post and path == "/api/pc/runtime":
            return handler.json_response(jobs.adapter.runtime)
        lookup = re.fullmatch(r"/api/pc/([0-9a-f]{32})/formal/([0-9]{1,9})",path)
        if post:
            size = int(handler.headers.get("Content-Length", "-1"))
            if size < 0 or size > (MAX_UPLOAD if path == "/api/pc/inspect" or lookup else 8192):
                handler.close_connection = True
                return handler.json_response({"error": "巡检原片需小于等于 1 GiB，修订请求不超过 8 KiB。"}, 413)
            mime = handler.headers.get_content_type()
            if lookup:
                job, number = lookup.groups()
                folder = jobs.root/job
                if mime != "application/octet-stream" or read(folder/"ready.json").get("schema") != 2:
                    raise ValueError("请选择 F3 正式回放任务。")
                token = json.loads(handler.headers.get("X-Playback-Identity","{}"))
                handler.connection.settimeout(120)
                handler.close_connection = True
                with jobs.writer, jobs.adapter.sdk.Playback(folder/"run") as book:
                    reply = playback.observation(book,jobs.adapter,folder,token,int(number),handler.rfile,size)
                return handler.json_response(reply)
            if path == "/api/pc/inspect":
                if mime != "application/octet-stream" or not size:
                    raise ValueError("请提交 MP4 原片。")
                handler.connection.settimeout(120)
                return handler.json_response(jobs.start(handler.rfile, size, day=handler.headers.get("X-Inspection-Date")), 202)
            if mime != "application/json":
                raise ValueError("请提交 JSON。")
            payload = json.loads(handler.rfile.read(size))
            if path == "/api/pc/sample" and payload == {}:
                return handler.json_response(jobs.start(None, 0, synthetic=True), 202)
            if path == "/api/pc/estimate":
                return handler.json_response(manual_estimate(jobs.adapter.sdk, payload))
        match = re.fullmatch(r"/api/pc/([0-9a-f]{32})(?:/(.*))?", path)
        if not match:
            raise FileNotFoundError()
        job, child = match.groups()
        folder = jobs.root / job
        if not post and not child:
            return handler.json_response(jobs.status(job))
        if post and child == "cancel" and jobs.active and jobs.active["id"] == job:
            jobs.cancel.set()
            return handler.json_response({"ok": True})
        if not (folder / "ready.json").is_file():
            raise FileNotFoundError()
        if post and child == "revise":
            return handler.json_response(jobs.revise(job, payload))
        if post and child == "find" and read(folder/"ready.json").get("schema") == 2:
            if not isinstance(payload,dict):
                raise ValueError("请提供正式果号")
            with jobs.writer, jobs.adapter.sdk.Playback(folder/"run") as book:
                reply = playback.find(book,payload)
            return handler.json_response(reply)
        if not post and child:
            if re.fullmatch(r"[0-9]{1,9}\.(png|json)", child) and (folder / child).is_file():
                return handler.send_file(folder / child)
            version, _, name = child.partition("/")
            file = None
            formal = re.fullmatch(r"([0-9a-f]{64})/(v[0-9]{1,10})/([a-z_.]+)",child)
            if formal and formal[3] in playback.FILES:
                branch,version,name = formal.groups()
                if read(folder/"ready.json").get("branch") != branch:
                    raise FileNotFoundError()
                root = folder/"run/review"/branch/version
                manifest = read(root/"manifest.json")
                identity = manifest["identity"]
                file = root/name
                if (identity["job"] != branch or version != "v"+str(identity["rev"]) or
                        (name != "manifest.json" and manifest["files"].get(name) != playback.book_sha(file))):
                    raise playback.SnapshotConflict("正式导出校验失败。")
            elif re.fullmatch(r"r[0-9]{4,10}", version) and name in EXPORTS:
                file = folder / "run/exports" / version / name
            if file and file.is_file():
                handler.send_response(200)
                handler.headers_common()
                handler.send_header("Content-Type", "application/json" if name.endswith("json") else "text/csv; charset=utf-8")
                handler.send_header("Content-Disposition", f'attachment; filename="pc-{version}-{name}"')
                handler.send_header("Content-Length", str(file.stat().st_size))
                handler.end_headers()
                if handler.command != "HEAD":
                    with file.open("rb") as source:
                        shutil.copyfileobj(source, handler.wfile)
                return
        raise FileNotFoundError()
    except FileNotFoundError:
        handler.json_response({"error": "未找到此巡检任务或资源。"}, 404)
    except playback.SnapshotConflict as exc:
        handler.json_response({"error":str(exc),"refresh":True},409)
    except BlockingIOError as exc:
        handler.close_connection = True
        handler.json_response({"error": str(exc)}, 409)
    except (ValueError, TypeError, OverflowError, OSError) as exc:
        handler.json_response({"error": str(exc)[:400]}, 400)
