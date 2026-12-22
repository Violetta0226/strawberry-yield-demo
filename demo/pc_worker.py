"""Local SDK job entry point. Run as a module so Windows spawn stays isolated."""
from pathlib import Path
import json
import sys
import time

from demo.adapters.pc_sdk import load_sdk, local_environment
from demo.pc_metrics import SDKMeter


def main():
    source, run, model, device, engine, day = sys.argv[1:]
    base = Path(run).parent
    started = time.perf_counter()
    previous = (None, 0.)

    def report(phase, count=None):
        nonlocal previous
        now = time.perf_counter()
        if phase == previous[0] and now - previous[1] < .18 and count != 1:
            return
        previous = phase, now
        status = dict(phase=phase, processed=count or 0, seconds=round(now-started, 3))
        if count and meter.last_frame and meter.last_frame["frame"] + 1 == count:
            status["last_frame"] = meter.last_frame
        tmp = base / "live.tmp"
        tmp.write_text(json.dumps(status), encoding="utf-8")
        tmp.replace(base / "live.json")

    local_environment()
    report("initializing")
    sdk = load_sdk()
    with SDKMeter(sdk, report, offline=True) as meter:
        sdk.analyze(source, run, model=model, device=device, engine=engine, day=day or None)
    data = meter.metrics()
    data["worker_ms"] = round(1000*(time.perf_counter()-started), 3)
    (base / "metrics.json").write_text(json.dumps(data), encoding="utf-8")


if __name__ == "__main__":
    main()
