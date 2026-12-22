"""Opt-in per-code event observers for PC SDK F3. No SDK objects are replaced."""
from collections import Counter
import sys
import threading
from time import perf_counter


class SDKMeter:
    """Measure Python call boundaries only. Don't synchronise GPU work or time it as CPU."""
    def __init__(self, sdk, notify, offline=False):
        self.sdk, self.notify, self.offline = sdk, notify, offline
        self.tool = None
        self.events = {}
        self.begin = {}
        self.times = Counter()
        self.calls = Counter()
        self.loading = False
        self.threads = None
        self.cpu = False
        self.owner = threading.get_ident()
        self.last_frame = None

    def phase(self, value, count=None):
        try:
            self.notify(value, count)
        except OSError:
            pass  # diagnostic writes must not interrupt inference

    def watch(self, fn, name):
        code = getattr(fn, "__code__", None)
        if not code or self.tool is None:
            return
        mon = sys.monitoring
        self.events[code] = name
        mon.set_local_events(self.tool, code, mon.events.PY_START | mon.events.PY_RETURN)

    def observe_predictor(self):
        # Ultralytics is imported lazily by SDK setup. Observe the functions
        # on the predictor's type, after construction and before its warmup.
        for cls, key in ((self.predictor, "preprocess"), (self.predictor, "inference"),
                         (self.predictor, "postprocess")):
            self.watch(getattr(cls, key, None), key)

    def start(self, code, offset):
        if threading.get_ident() != self.owner:
            return
        name = self.events.get(code)
        if not name:
            return
        if name == "backend":
            self.loading = True
            self.phase("initializing")
        elif name == "setup":
            self.phase("weights")
        elif name == "predict" and self.loading:
            self.phase("warmup")
        if not self.loading or name in ("backend", "setup"):
            self.begin[name] = perf_counter()

    def end(self, code, offset, value):
        if threading.get_ident() != self.owner:
            return
        name = self.events.get(code)
        start = self.begin.pop(name, None)
        if start is not None:
            self.times[name] += 1000 * (perf_counter() - start)
            self.calls[name] += 1
        if name == "setup":
            self.predictor = type(value)
            self.cpu = getattr(getattr(value, "device", None), "type", "") == "cpu"
            if self.cpu:
                self.observe_predictor()
        elif name == "backend":
            self.loading = False
            self.threads = sys.modules["torch"].get_num_threads()
            self.phase("processing")
        elif name == "record" and self.offline:
            # An observation belongs to one decoded frame. Formal identities
            # are only assigned later, after the backwards pass of the SDK.
            self.last_frame = dict(frame=value["frame"],
                                   visible=sum(o["conf"] >= .25 for o in value["instances"]))
            self.phase("processing", value["frame"] + 1)

    def __enter__(self):
        mon = getattr(sys, "monitoring", None)
        if mon:
            for i in (3, 4):
                try:
                    mon.use_tool_id(i, "strawberry_observation")
                except ValueError:
                    continue
                self.tool = i
                break
        if self.tool is not None:
            mon.register_callback(i, mon.events.PY_START, self.start)
            mon.register_callback(i, mon.events.PY_RETURN, self.end)
            engine, backend = self.sdk.engine, self.sdk.backend
            for fn, name in ((backend.Backend.__init__, "backend"), (engine.v.setup, "setup"),
                             (engine.Detector.predict, "predict"), (backend.FastDetector.predict, "predict"),
                             (backend.Backend.infer, "sdk"), (engine.record, "record")):
                self.watch(fn, name)
        return self

    def __exit__(self, *exc):
        if self.tool is not None:
            m = sys.monitoring
            for code in self.events:
                m.set_local_events(self.tool, code, 0)
            for event in (m.events.PY_START, m.events.PY_RETURN):
                m.register_callback(self.tool, event, None)
            m.free_tool_id(self.tool)
            self.tool = None

    def metrics(self):
        data = {key + "_ms": round(v, 3) for key, v in self.times.items()}
        if self.threads:
            data["torch_threads"] = self.threads
        data["forwards"] = self.calls["inference"] if self.cpu else self.calls["sdk"]
        if self.calls["sdk"] and self.calls["inference"] == self.calls["sdk"]:
            # Includes packing, contour extraction and double-window merging.
            data["post_total_ms"] = round(self.times["sdk"] + self.times["record"]
                                         - self.times["inference"] - self.times["preprocess"], 3)
            data["network_fps"] = round(1000 * self.calls["inference"] / max(.001, self.times["inference"]), 3)
        return data
