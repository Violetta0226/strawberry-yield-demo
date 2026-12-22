"""Compare real same-source benchmark outputs, independent of clocks and PNG compression."""
import csv
import gzip
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "demo/checks/v7"


def analyze(name):
    run = json.loads((RESULTS / (name+".json")).read_text(encoding="utf-8"))
    assert not run["errors"] and all(r["phase"]=="complete" and not r["failures"] for r in run["runs"])
    native = run["runs"][2]["full"]
    folder = ROOT / "outputs/pc_sdk" / native["id"] / "run/analysis"
    with gzip.open(folder / "raw.jsonl.gz","rt",encoding="utf8") as src:
        packets = [json.loads(line) for line in src]
    info = json.loads((folder / "complete.json").read_text(encoding="utf-8"))
    with (folder / "timings.csv").open(encoding="utf-8-sig") as src:
        timings = list(csv.DictReader(src))
    print(name, json.dumps(dict(
        run_ms=[round(r["ms"],1) for r in run["runs"]],
        backend=native["inference"]["engine"], frames=len(packets),
        decode_s=round(sum(float(t["decoded"])-float(t["decode_start"]) for t in timings),4),
        prediction_s=round(sum(float(t["pred"]) for t in timings),4),
        load_s=round(info["inference"]["load_s"],4), warm_s=round(info["inference"]["warm_s"],4),
        nonzero_progress=sorted(set(p[1] for p in run["progress"] if p[1] and p[1]>0)) if name=="before"
                          else len(set(p[1] for p in run["progress"] if p[1] and p[1]>0)),
        job=native["id"]), ensure_ascii=False))
    if name!="before":
        for f in run["runs"][1]["frames"]:
            assert f["metric"]["cache_hit"] and f["metric"]["loads"]==1 and f["metric"]["forwards"]==0
        assert run["runs"][3]["full"]["cache"]
    samples=[[f["n"], f["markers"], f["classes"]] for f in run["runs"][0]["frames"]]
    for rep in run["runs"][:2]:
        assert [[f["n"],f["markers"],f["classes"]] for f in rep["frames"]]==samples
    return samples, native["source"], packets, native["classes"], native["pending"]


if __name__=="__main__":
    original=analyze("before")
    for test in sys.argv[1:] or ["after","final"]:
        current=analyze(test)
        assert original==current, f"Comparison failed: {test}"
        print("MATCH: V001 observations, marker count, full source, every decoded SDK record, entity counts")
