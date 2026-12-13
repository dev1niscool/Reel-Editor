"""`frames --times t1,t2,...`: PNG stills from the latest render so the AI can look at its work."""
from __future__ import annotations

from pathlib import Path
from typing import Optional

from . import safepath, tools
from .proto import EngineError, progress


def run(project_dir: Path, times: list, file: Optional[Path] = None, width: int = 540) -> dict:
    from .render import latest_render
    project_dir = safepath.local_path(project_dir)
    safepath.check_project_dirs(project_dir)
    out_dir = safepath.check_directory(project_dir, "work/frames")
    src = safepath.local_path(file) if file else latest_render(project_dir)
    if src is None or not src.exists():
        raise EngineError("NO_RENDER", "no rendered video to take frames from",
                          "There's no video to look at yet. Make a preview first.")
    if not times:
        raise EngineError("BAD_ARGS", "no times given", "Reel Editor didn't say which moments to show.")
    from .probe import probe
    dur = probe(src, quick=True)["duration"]
    # Even an explicit --file is read-only. Stills belong under project scratch.
    out_dir.mkdir(parents=True, exist_ok=True)
    out = []
    for n, t in enumerate(times):
        t = max(0.0, min(float(t), max(0.0, dur - 0.05)))
        png = out_dir / f"{src.stem}_{t:07.2f}.png"
        tools.text_run([tools.ffmpeg(), "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
                        "-ss", f"{t:.3f}", *tools.local_input(src), "-frames:v", "1",
                        "-vf", f"scale={width}:-2", tools.local_output(png)], 60, "frame grab")
        out.append({"t": round(t, 3), "file": str(png)})
        progress("frames", 100 * (n + 1) / len(times), "Looking at your video")
    return {"video": str(src), "frames": out}
