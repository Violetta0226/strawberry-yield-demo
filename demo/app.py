"""Loopback-only web demo with pluggable inference and no web framework dependency."""
from __future__ import annotations

import argparse
import hashlib
import importlib
import json
import mimetypes
from pathlib import Path
import re
import sys
import threading
import time
import webbrowser
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from demo.contracts import (ContractError, MAX_FRAMES, MAX_IMAGE_BYTES, MAX_PIXELS,
                            decode_image, validate_image_bytes, metadata, validate_context, validate_result)
from demo.measurement_reference import REFERENCE_SOURCE, read_measurement_reference
from demo.media_reference import V001_REFERENCE, verified_video_metadata
from demo.recorded_replay import REPLAY_SOURCE, read_recorded_replay
from demo.rtsp_bridge import RtspBridge
from demo.pc_inspection import Inspections, handle_inspection
from demo.adapters.pc_sdk import RACK_PREVIEW, SDK_VERSION

WEB = Path(__file__).resolve().parent / "web"
MEASUREMENT_REFERENCE_PATH = ROOT / REFERENCE_SOURCE
REPLAY_MANIFEST_PATH = REPLAY_SOURCE
SAMPLE_PATHS = {
    "enterprise-video": (ROOT / "data/raw_video/V001_enterprise_strawberry.mp4", "企业视频 V001", "video"),
    "enterprise-frame": (ROOT / "data/frames/V001_1fps/V001_f000000_t000000ms.png", "企业视频首帧（原始抽帧）", "image"),
    "harvest-photo": (ROOT / "data/raw_photos/P001_harvest_tray_84ef4220.jpg", "盒装草莓照片（不作单果实测配对）", "image"),
    "pc-rack": (RACK_PREVIEW, "模型组合成短片 · 仅演示", "video"),
}


def load_adapter(spec, config):
    warnings = []
    if spec == "auto":
        try:
            return load_adapter("pc", config)
        except RuntimeError:
            warnings.append("PC SDK 环境不可用，请用 demo/启动模型.cmd 启动草莓识别。")
        try:
            return load_adapter("aruco", config)[0], warnings
        except RuntimeError:
            warnings.append("当前解释器无法运行可选 ArUco 依赖，已进入输入预览模式。")
            spec = "none"
    builtins = {"none": "demo.adapters.unconfigured:create_adapter", "aruco": "demo.adapters.aruco:create_adapter",
                "team": "demo.adapters.team_yolo:create_adapter", "pc": "demo.adapters.pc_sdk:create_adapter"}
    target = builtins.get(spec, spec.removeprefix("python:"))
    if ":" not in target:
        raise ValueError("adapter 应为 auto / none / aruco / team / pc 或 python:模块:工厂")
    module_name, factory_name = target.rsplit(":", 1)
    factory = getattr(importlib.import_module(module_name), factory_name)
    adapter = factory(config)
    metadata(adapter.metadata)
    if not callable(getattr(adapter, "predict", None)):
        raise ValueError("适配器必须实现 predict(image_bytes, context)")
    return adapter, warnings


class DemoServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, adapter, warnings):
        super().__init__(address, Handler)
        self.adapter = adapter
        self.warnings = warnings
        self.inference_lock = threading.Lock()
        self.inspections = Inspections(adapter, self.inference_lock) if adapter.metadata.get("profile") == "pc-sdk-1" else None
        self.rtsp = RtspBridge(ROOT)
        self.recorded_replay = read_recorded_replay(REPLAY_MANIFEST_PATH)

    def server_close(self):
        if getattr(self, "inspections", None):
            self.inspections.cancel.set()
            if getattr(self.inspections, "worker", None):
                self.inspections.worker.join(timeout=5)
        if hasattr(self, "rtsp"):
            self.rtsp.disconnect()
        if self.inspections:
            self.adapter.shutdown()
        super().server_close()


class Handler(BaseHTTPRequestHandler):
    server_version = "StrawberryDemo/1.0"

    def setup(self):
        super().setup()
        self.connection.settimeout(30)

    def handle(self):
        # Browsers routinely close a video Range request after a seek; cancellation
        # can also disconnect an inference response. Neither is a server fault.
        try:
            super().handle()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, TimeoutError):
            pass

    def log_message(self, fmt, *args):
        # Request bodies, images and configuration are never logged.
        if getattr(self, "path", "").startswith("/api/rtsp/"):
            # Even an accidental URL in an RTSP request's query string must
            # not put camera credentials in the local server logs.
            print("[demo] RTSP request", flush=True)
            return
        print(f"[demo] {fmt % args}", flush=True)

    def headers_common(self, cache_control="no-store"):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", cache_control)
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")

    def trusted_request(self):
        host = self.headers.get("Host", "").lower()
        port = self.server.server_address[1]
        allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if host not in allowed_hosts:
            self.json_response({"error": "仅允许本机 localhost / 127.0.0.1 访问"}, 403)
            return False
        origin = self.headers.get("Origin")
        if origin and origin not in {f"http://{h}" for h in allowed_hosts}:
            self.json_response({"error": "拒绝跨来源请求"}, 403)
            return False
        return True

    def json_response(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.headers_common()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.trusted_request():
            return
        path = urlparse(self.path).path
        if path.startswith("/api/pc/"):
            return handle_inspection(self, path)
        if path == "/api/status":
            info = metadata(self.server.adapter.metadata)
            warnings = list(self.server.warnings)
            if not any(info["capabilities"][key] for key in ("detection", "segmentation")):
                warnings.append("本次服务尚未启用草莓模型。新版 PC SDK 支持 CPU / CUDA，使用 --adapter pc 启用。")
            self.json_response({"adapter": info, "warnings": warnings,
                                "limits": {"max_image_bytes": MAX_IMAGE_BYTES, "max_pixels": MAX_PIXELS, "max_frames": MAX_FRAMES},
                                "samples": [{"id": key, "name": name, "kind": kind, "url": f"/samples/{key}",
                                             **(verified_video_metadata(file, ROOT / V001_REFERENCE) if key == "enterprise-video" else {}),
                                             **({"synthetic_files": self.server.adapter.sample_files} if key == "pc-rack" else {})}
                                            for key, (file, name, kind) in SAMPLE_PATHS.items()
                                            if file.is_file() and (key != "pc-rack" or self.server.inspections)]})
            return
        if path == "/api/measurement-reference":
            self.json_response(read_measurement_reference(MEASUREMENT_REFERENCE_PATH))
            return
        if path == "/api/demo-replay":
            self.json_response(self.server.recorded_replay.manifest)
            return
        if path.startswith("/api/demo-replay/frame/"):
            match = re.fullmatch(r"/api/demo-replay/frame/(0|[1-9][0-9]?)", path)
            frame = self.server.recorded_replay.frame(int(match.group(1))) if match else None
            if not frame:
                self.json_response({"error": "未找到已审核归档帧"}, 404)
                return
            mime, data = frame
            self.send_response(200)
            self.headers_common()
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)
            return
        if path == "/api/rtsp/status":
            self.json_response(self.server.rtsp.status())
            return
        if path == "/api/rtsp/frame":
            frame = self.server.rtsp.frame()
            if frame is None:
                self.json_response({"error": "尚无可用的 RTSP 实际画面", **self.server.rtsp.status()}, 409)
                return
            jpeg, width, height, sequence = frame
            self.send_response(200)
            self.headers_common()
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(jpeg)))
            self.send_header("X-Frame-Sequence", str(sequence))
            self.send_header("X-Frame-Width", str(width))
            self.send_header("X-Frame-Height", str(height))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(jpeg)
            return
        routes = {"/": WEB / "index.html", "/index.html": WEB / "index.html",
                  "/v7.js": WEB / "v7.js", "/v7.css": WEB / "v7.css", "/v7-work.js": WEB / "v7-work.js",
                  "/counts.js": WEB / "counts.js", "/counts.css": WEB / "counts.css",
            "/pc.js": WEB / "pc.js", "/pc.css": WEB / "pc.css",
                  "/app.js": WEB / "app.js", "/report.js": WEB / "report.js", "/styles.css": WEB / "styles.css",
                  "/round3.css": WEB / "round3.css", "/round4.css": WEB / "round4.css", "/product.css": WEB / "product.css", "/round5.css": WEB / "round5.css", "/media.css": WEB / "media.css", "/round6.css": WEB / "round6.css", "/review6.css": WEB / "review6.css", "/analytics6.css": WEB / "analytics6.css", "/motion.css": WEB / "motion.css", "/motion.js": WEB / "motion.js",
                  "/assets/strawberry-studies.jpg": WEB / "assets" / "strawberry-studies.jpg",
                  "/assets/botanical-lightfield.jpg": WEB / "assets" / "botanical-lightfield.jpg",
                  "/assets/botanical-matte.jpg": WEB / "assets" / "botanical-matte.jpg",
                  "/assets/greenhouse-paper.jpg": WEB / "assets" / "greenhouse-paper.jpg",
                  "/assets/greenhouse-strawberries.jpg": WEB / "assets" / "greenhouse-strawberries.jpg",
                  "/assets/greenhouse-day-v2.jpg": WEB / "assets" / "greenhouse-day-v2.jpg",
                  "/assets/greenhouse-night.jpg": WEB / "assets" / "greenhouse-night.jpg",
                  "/assets/fonts/SourceHanSerifSC-Bold.otf": WEB / "assets" / "fonts" / "SourceHanSerifSC-Bold.otf"}
        file = routes.get(path)
        if path.startswith("/samples/"):
            entry = SAMPLE_PATHS.get(path.removeprefix("/samples/"))
            file = entry[0] if entry else None
        if file is None or not file.is_file():
            self.json_response({"error": "未找到资源"}, 404)
            return
        self.send_file(file)

    def send_file(self, file):
        size = file.stat().st_size
        start, end, code = 0, size - 1, 200
        range_header = self.headers.get("Range")
        if range_header:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header)
            try:
                if not match or not any(match.groups()):
                    raise ValueError()
                left, right = match.groups()
                if not left:
                    suffix = int(right)
                    if suffix <= 0:
                        raise ValueError()
                    start = max(0, size - suffix)
                else:
                    start = int(left)
                    end = min(int(right), size - 1) if right else size - 1
                if start > end or start >= size:
                    raise ValueError()
            except ValueError:
                self.send_response(416)
                self.headers_common()
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            code = 206
        self.send_response(code)
        # The fixed open-source typeface is public, immutable project content;
        # keep all other assets/API responses uncached as before.
        is_local_font = file == WEB / "assets" / "fonts" / "SourceHanSerifSC-Bold.otf"
        self.headers_common("private, max-age=86400" if is_local_font else "no-store")
        self.send_header("Content-Type", "font/otf" if is_local_font else mimetypes.guess_type(file.name)[0] or "application/octet-stream")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if self.command == "HEAD":
            return
        with file.open("rb") as stream:
            stream.seek(start)
            remaining = end - start + 1
            while remaining:
                data = stream.read(min(64 * 1024, remaining))
                if not data:
                    break
                self.wfile.write(data)
                remaining -= len(data)

    def do_POST(self):
        if not self.trusted_request():
            return
        path = urlparse(self.path).path
        if path.startswith("/api/pc/"):
            return handle_inspection(self, path)
        if path in {"/api/rtsp/connect", "/api/rtsp/disconnect"}:
            self.rtsp_control(path)
            return
        if path == "/api/report":
            self.export_report()
            return
        if path != "/api/infer":
            self.json_response({"error": "未找到接口"}, 404)
            return
        try:
            binary = self.headers.get_content_type() == "image/png" and self.server.inspections is not None
            if not binary and self.headers.get_content_type() != "application/json":
                raise ContractError("请求必须使用 application/json 或 PC 原帧 PNG")
            raw_length = self.headers.get("Content-Length", "")
            if not raw_length.isdigit():
                raise ContractError("缺少有效 Content-Length")
            length = int(raw_length)
            if length > (MAX_IMAGE_BYTES if binary else ((MAX_IMAGE_BYTES + 2) // 3) * 4 + 16384):
                self.close_connection = True
                self.json_response({"error": "请求超过图像大小限制"}, 413)
                return
            body = self.rfile.read(length)
            if len(body) != length:
                raise ContractError("请求正文不完整")
            if binary:
                header = self.headers.get("X-Frame-Context", "")
                if len(header) > 8192 or not body.startswith(b"\x89PNG"):
                    raise ContractError("帧信息或 PNG 无效")
                image_bytes, width, height = validate_image_bytes(body)
                frame_context = json.loads(unquote(header))
            else:
                request = json.loads(body)
                if not isinstance(request, dict):
                    raise ContractError("请求必须是 JSON 对象")
                image_bytes, width, height = decode_image(request.get("image_base64"))
                frame_context = request.get("context")
            context = validate_context(frame_context, width, height)
            context["input_sha256"] = hashlib.sha256(image_bytes).hexdigest()
        except (ValueError, TypeError, UnicodeError, TimeoutError) as exc:
            self.json_response({"error": f"输入无效：{exc}"}, 400)
            return
        if not self.server.inference_lock.acquire(blocking=False):
            self.json_response({"error": "模型正在处理另一帧，请稍后重试"}, 409)
            return
        try:
            started = time.perf_counter()
            raw = self.server.adapter.predict(image_bytes, context)
            info = metadata(self.server.adapter.metadata)
            result = validate_result(raw, info, context)
            if self.server.inspections is not None and "performance" in raw:
                result["performance"] = raw["performance"]
            result.update({"adapter": info, "context": context,
                           "duration_ms": round((time.perf_counter() - started) * 1000, 2)})
            self.json_response(result)
        except ContractError as exc:
            self.json_response({"error": f"推理适配器输出不符合约定：{exc}"}, 422)
        except Exception as exc:
            # Local prototype: show the model's actionable error, never return fake detections.
            self.json_response({"error": f"推理未完成：{str(exc)[:1200]}"}, 422)
        finally:
            self.server.inference_lock.release()

    def export_report(self):
        """Build a local one-page report without logging its private document."""
        try:
            if self.headers.get("Content-Type", "").split(";")[0].strip() != "application/json":
                raise ValueError()
            raw_length = self.headers.get("Content-Length", "")
            if not raw_length.isdigit():
                raise ValueError()
            length = int(raw_length)
            if length > 3 * 1024 * 1024:
                self.close_connection = True
                self.json_response({"error": "报告数据超过 3 MiB 限制"}, 413)
                return
            body = self.rfile.read(length)
            if len(body) != length:
                raise ValueError()
            document = json.loads(body)
            if not isinstance(document, dict):
                raise ValueError()
        except (ValueError, TypeError, UnicodeError, TimeoutError, RecursionError):
            self.json_response({"error": "报告请求格式无效，请从当前有效观测重新导出。"}, 400)
            return
        try:
            from demo.report import build_report, ReportUnavailable
        except ImportError:
            self.json_response({"error": "PDF 报告组件暂不可用；仍可导出 CSV 和 JSON。"}, 503)
            return
        try:
            data = build_report(document)
            if not isinstance(data, bytes) or not data.startswith(b"%PDF-"):
                raise RuntimeError("invalid report payload")
        except ReportUnavailable:
            self.json_response({"error": "PDF 报告组件暂不可用；仍可导出 CSV 和 JSON。"}, 503)
            return
        except (ValueError, TypeError):
            self.json_response({"error": "报告数据无效，请从当前有效观测重新导出。"}, 400)
            return
        except Exception:
            self.json_response({"error": "报告生成失败，请先导出 CSV / JSON。"}, 500)
            return
        self.send_response(200)
        self.headers_common()
        self.send_header("Content-Type", "application/pdf")
        self.send_header("Content-Disposition", 'attachment; filename="strawberry-observation.pdf"')
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def rtsp_control(self, path):
        # Camera credentials may be included in the URL. Never echo parsing
        # details or values, and keep the request length strictly bounded.
        try:
            if self.headers.get("Content-Type", "").split(";")[0].strip() != "application/json":
                raise ValueError()
            raw_length = self.headers.get("Content-Length", "")
            if not raw_length.isdigit():
                raise ValueError()
            length = int(raw_length)
            if length > 16000:
                self.close_connection = True
                self.json_response({"error": "RTSP 请求过大"}, 413)
                return
            body = self.rfile.read(length)
            request = json.loads(body)
            if len(body) != length or not isinstance(request, dict):
                raise ValueError()
            if path == "/api/rtsp/connect":
                if set(request) != {"url"}:
                    raise ValueError()
                self.json_response(self.server.rtsp.connect(request["url"]), 202)
            else:
                if request:
                    raise ValueError()
                self.json_response(self.server.rtsp.disconnect())
        except (ValueError, TypeError, UnicodeError, TimeoutError):
            self.json_response({"error": "RTSP 请求无效，请检查视频流地址和输入格式。"}, 400)


def pc_demo_running(port):
    """Reuse a running PC demo without sending user media or touching other services."""
    conn = HTTPConnection("127.0.0.1", port, timeout=1.5)
    try:
        conn.request("GET", "/api/status")
        response = conn.getresponse()
        if response.status != 200 or not response.getheader("Server", "").startswith("StrawberryDemo/"):
            return False
        info = json.loads(response.read(65536))
        return info["adapter"]["profile"] == "pc-sdk-1" and info["adapter"]["version"] == SDK_VERSION
    except (HTTPException, OSError, ValueError, TypeError, KeyError):
        return False
    finally:
        conn.close()


def open_demo(port):
    url = f"http://127.0.0.1:{port}/"
    try:
        if webbrowser.open(url):
            return
    except (OSError, webbrowser.Error):
        pass
    print(f"请在浏览器中打开 {url}", flush=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open-browser", action="store_true", help="启动后自动打开本地页面")
    parser.add_argument("--adapter", default="auto", help="auto / pc / none / aruco / team / python:module:factory")
    parser.add_argument("--config", type=Path, help="适配器 JSON 配置；不写入浏览器或日志")
    args = parser.parse_args(argv)
    try:
        if not 0 <= args.port <= 65535:
            raise ValueError("端口范围应为 0–65535")
        if (args.open_browser and args.port and not args.config and args.adapter in ("auto", "pc")
                and pc_demo_running(args.port)):
            print(f"草莓模型服务正在运行，正在打开 http://127.0.0.1:{args.port}/", flush=True)
            open_demo(args.port)
            return
        config = json.loads(args.config.read_text(encoding="utf-8")) if args.config else {}
        if not isinstance(config, dict):
            raise ValueError("配置必须是 JSON 对象")
        adapter, warnings = load_adapter(args.adapter, config)
        server = DemoServer(("127.0.0.1", args.port), adapter, warnings)
    except Exception as exc:
        parser.exit(1, f"启动失败：{exc}\n")
    info = metadata(adapter.metadata)
    print(f"草莓演示： http://127.0.0.1:{server.server_address[1]}/", flush=True)
    print(f"当前适配器：{info['name']}；按 Ctrl+C 停止。", flush=True)
    for warning in warnings:
        print(warning, flush=True)
    try:
        if args.open_browser:
            print("使用期间请保持此窗口开启。", flush=True)
            threading.Thread(target=open_demo, args=(server.server_port,), daemon=True).start()
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
