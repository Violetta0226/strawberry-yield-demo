"""Start a fresh loopback instance per benchmark; tests never replace a live demo."""
import os, subprocess, sys, threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from demo.app import DemoServer, load_adapter

if __name__ == "__main__":
    os.chdir(ROOT)
    server = DemoServer(("127.0.0.1",0), *load_adapter("pc", {}))
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        env = dict(os.environ, DEMO_URL=f"http://127.0.0.1:{server.server_port}/")
        sys.exit(subprocess.call(["node","demo/tests/v7_bench.cjs",*sys.argv[1:]], env=env))
    finally:
        server.shutdown()
        server.server_close()
