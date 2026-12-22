"""Optional single-session RTSP JPEG bridge for the loopback demo.

No connection is made until explicitly requested. The capture worker is an
isolated process so a stalled/native video decoder cannot hang the web server;
its input URL travels via stdin, never in argv, log output or API status.
"""
from __future__ import annotations

import os
from pathlib import Path
import struct
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit

from demo.contracts import MAX_IMAGE_BYTES, MAX_PIXELS

_HEADER = struct.Struct("!cI")
_DIMENSIONS = struct.Struct("!II")
_MAX_URL_BYTES = 4096
_STALE_SECONDS = 12.0
_MESSAGES = {
    "idle": "尚未连接 RTSP 视频流。",
    "connecting": "正在连接 RTSP 视频流…",
    "streaming": "已连接，显示实际接收的抽样画面。",
    "disconnected": "RTSP 视频流已断开。",
    "error": "RTSP 连接失败或视频流中断，请核对地址、权限和网络。",
    "unavailable": "当前 Python 环境不支持 OpenCV/FFmpeg RTSP 采集；请使用本地视频或配置支持 RTSP 的环境。",
    "oversize": "RTSP 画面超过本机 Demo 的尺寸或编码大小限制。",
    "timeout": "未在限定时间收到 RTSP 画面，请检查摄像头和网络后重试。",
}


def validate_rtsp_url(value: object) -> str:
    """Accept a single explicit RTSP/Rtsps URL; errors must not echo it."""
    try:
        if not isinstance(value, str) or not value or len(value.encode("utf-8")) > _MAX_URL_BYTES:
            raise ValueError()
        if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in value):
            raise ValueError()
        parsed = urlsplit(value)
        if parsed.scheme.lower() not in {"rtsp", "rtsps"} or not parsed.hostname or not parsed.netloc or "#" in value:
            raise ValueError()
        if parsed.port is not None and not 1 <= parsed.port <= 65535:
            raise ValueError()
        return value
    except (UnicodeError, ValueError):
        raise ValueError("请输入有效的 rtsp:// 或 rtsps:// 视频流地址。") from None


class RtspBridge:
    """Keep only the current received JPEG, not a frame history or URL."""
    def __init__(self, root: Path):
        self.root = root
        self._lock = threading.Lock()
        self._control = threading.Lock()
        self._generation = 0
        self._process = None
        self._status = "idle"
        self._message = _MESSAGES["idle"]
        self._latest: tuple[bytes, int, int, int] | None = None
        self._last_update = 0.0

    def status(self):
        with self._lock:
            frame = self._latest
            return {"status": self._status, "message": self._message,
                    "width": frame[1] if frame else None,
                    "height": frame[2] if frame else None,
                    "frame_seq": frame[3] if frame else None}

    def frame(self):
        with self._lock:
            return self._latest if self._status == "streaming" else None

    @staticmethod
    def _stop_process(process):
        if process is None:
            return
        try:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=1.0)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=1.0)
        except (OSError, subprocess.TimeoutExpired):
            pass

    def _stop_locked(self, state="disconnected", message=None):
        with self._lock:
            self._generation += 1
            process, self._process = self._process, None
            self._status = state
            self._message = message or _MESSAGES[state]
            self._latest = None
        self._stop_process(process)

    def disconnect(self):
        with self._control:
            self._stop_locked()
            return self.status()

    def connect(self, value):
        url = validate_rtsp_url(value)
        with self._control:
            self._stop_locked()
            with self._lock:
                generation = self._generation
                self._status = "connecting"
                self._message = _MESSAGES["connecting"]
                self._last_update = time.monotonic()
            process = None
            try:
                process = subprocess.Popen([sys.executable, "-m", "demo.rtsp_bridge", "--capture-worker"],
                                           cwd=str(self.root), stdin=subprocess.PIPE,
                                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                # Short bounded URL, through the worker's private pipe only.
                assert process.stdin is not None
                process.stdin.write(url.encode("utf-8") + b"\n")
                process.stdin.close()
                with self._lock:
                    self._process = process
                threading.Thread(target=self._receive, args=(generation, process), daemon=True).start()
                threading.Thread(target=self._watch, args=(generation, process), daemon=True).start()
            except (OSError, ValueError, AssertionError, RuntimeError):
                self._stop_process(process)
                self._stop_locked("unavailable")
            return self.status()

    def _receive(self, generation, process):
        sequence = 0
        final_state, final_message = "error", _MESSAGES["error"]
        try:
            stream = process.stdout
            while stream is not None:
                header = stream.read(_HEADER.size)
                if len(header) != _HEADER.size:
                    break
                kind, size = _HEADER.unpack(header)
                if kind in {b"U", b"E", b"L"} and size == 0:
                    if kind == b"U":
                        final_state, final_message = "unavailable", _MESSAGES["unavailable"]
                    elif kind == b"L":
                        final_message = _MESSAGES["oversize"]
                    break
                if kind != b"F" or not _DIMENSIONS.size < size <= MAX_IMAGE_BYTES + _DIMENSIONS.size:
                    break
                payload = stream.read(size)
                if len(payload) != size:
                    break
                width, height = _DIMENSIONS.unpack_from(payload)
                jpeg = payload[_DIMENSIONS.size:]
                if not 0 < width * height <= MAX_PIXELS or not jpeg.startswith(b"\xff\xd8"):
                    break
                sequence += 1
                with self._lock:
                    if generation != self._generation:
                        return
                    self._status, self._message = "streaming", _MESSAGES["streaming"]
                    self._latest = (jpeg, width, height, sequence)
                    self._last_update = time.monotonic()
        except (OSError, ValueError, struct.error):
            pass
        finally:
            self._stop_process(process)
            try:
                if process.stdout is not None:
                    process.stdout.close()
            except OSError:
                pass
            with self._lock:
                if generation == self._generation:
                    self._process = None
                    self._status, self._message = final_state, final_message
                    self._latest = None

    def _watch(self, generation, process):
        # The worker also sets decoder open/read timeouts. This is a hard
        # process-level fallback if a platform decoder ignores its timeout.
        while process.poll() is None:
            time.sleep(0.5)
            with self._lock:
                if generation != self._generation or self._process is not process:
                    return
                stale = time.monotonic() - self._last_update > _STALE_SECONDS
            if stale:
                with self._control:
                    with self._lock:
                        current = generation == self._generation and self._process is process
                        stale = time.monotonic() - self._last_update > _STALE_SECONDS
                    if current and stale:
                        self._stop_locked("error", _MESSAGES["timeout"])
                return


def _capture_worker():
    # Reserve a protocol output fd before redirecting all Python and native
    # decoder logs to the null device (they can contain a camera URL).
    output = os.fdopen(os.dup(sys.stdout.fileno()), "wb", buffering=0)
    with open(os.devnull, "wb") as null:
        os.dup2(null.fileno(), sys.stdout.fileno())
        os.dup2(null.fileno(), sys.stderr.fileno())

    def send(kind, payload=b""):
        packet = _HEADER.pack(kind, len(payload)) + payload
        while packet:
            written = output.write(packet)
            if not written:
                raise BrokenPipeError()
            packet = packet[written:]

    capture = None
    try:
        url = validate_rtsp_url(sys.stdin.buffer.readline(_MAX_URL_BYTES + 2).decode("utf-8").removesuffix("\n"))
        # Restrict the backend protocol family to video transport. No arbitrary
        # URLs/files, external processes or network discovery beyond this input.
        os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = "rtsp_transport;tcp|protocol_whitelist;rtsp,rtsps,rtp,srtp,tcp,udp,tls,crypto"
        try:
            import cv2
        except (ImportError, OSError):
            local = Path(__file__).resolve().parents[1] / "data" / ".runtime" / "packages"
            sys.path.insert(0, str(local))
            try:
                import cv2
            except (ImportError, OSError):
                send(b"U")
                return
        needed = ("CAP_FFMPEG", "CAP_PROP_OPEN_TIMEOUT_MSEC", "CAP_PROP_READ_TIMEOUT_MSEC")
        if not all(hasattr(cv2, name) for name in needed):
            send(b"U")
            return
        if hasattr(cv2, "videoio_registry") and not cv2.videoio_registry.hasBackend(cv2.CAP_FFMPEG):
            send(b"U")
            return
        capture = cv2.VideoCapture()
        if not capture.open(url, cv2.CAP_FFMPEG, [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, 5000, cv2.CAP_PROP_READ_TIMEOUT_MSEC, 3000]):
            send(b"E")
            return
        del url
        last_output = 0.0
        while True:
            success, image = capture.read()
            if not success or image is None:
                send(b"E")
                return
            # Decode live input continuously (no queued history), but issue no
            # more than 8 preview JPEGs per second.
            now = time.monotonic()
            if now - last_output < 0.125:
                continue
            height, width = map(int, image.shape[:2])
            if not 0 < width * height <= MAX_PIXELS:
                send(b"L")
                return
            success, encoded = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 82])
            if not success:
                send(b"E")
                return
            jpeg = encoded.tobytes()
            if len(jpeg) > MAX_IMAGE_BYTES:
                send(b"L")
                return
            send(b"F", _DIMENSIONS.pack(width, height) + jpeg)
            last_output = now
    except (BrokenPipeError, KeyboardInterrupt):
        pass
    except Exception:
        # No exception text or URL is ever forwarded to the server/browser.
        try:
            send(b"E")
        except OSError:
            pass
    finally:
        if capture is not None:
            capture.release()
        output.close()


if __name__ == "__main__" and sys.argv[1:] == ["--capture-worker"]:
    _capture_worker()
