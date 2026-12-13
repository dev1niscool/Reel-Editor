"""Test engine: starts a grandchild process, reports both pids, then sleeps until killed."""
import json
import subprocess
import signal
import sys
import time

child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
# Some container init processes do not reap orphaned zombies. Wait for our
# own child on group termination without ever sending it a signal ourselves.
def reap(signum, frame):
    child.wait(timeout=5)
    sys.exit(0)


signal.signal(signal.SIGTERM, reap)
print(json.dumps({"event": "progress", "stage": "sleep", "pct": 1, "message": f"{child.pid}"}), flush=True)
time.sleep(120)
