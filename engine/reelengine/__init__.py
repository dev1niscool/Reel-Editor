"""Reel Editor media engine."""
import os

# The packaged speech libraries consult these flags at import time. Model setup
# uses a separate explicit downloader that never reads Hub tokens or credentials.
for _name in ("HF_HUB_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "HF_HUB_DISABLE_IMPLICIT_TOKEN",
              "HF_HUB_DISABLE_XET", "DO_NOT_TRACK", "ORT_DISABLE_TELEMETRY"):
    os.environ[_name] = "1"

# The Linux CTranslate2 wheel can initialize UCX on import. We don't use
# its optional diagnostics service or its per-user Unix socket.
os.environ["UCX_VFS_ENABLE"] = "n"

__version__ = "0.2.0"
