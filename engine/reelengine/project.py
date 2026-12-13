"""project.json: create, load, validate, save, and the word-anchor -> output-time mapping.

project.json is the only file the AI edits; the engine renders it deterministically. Saves are
atomic (write a temp file, then replace) so a crash mid-save can never leave half a project.
"""
from __future__ import annotations

import copy
import datetime as _dt
import json
import math
import os
import re
import tempfile
import unicodedata
import uuid
from pathlib import Path
from typing import Optional

from . import cut as cutmod
from . import safepath
from .proto import EngineError

SCHEMA_PATH = Path(__file__).resolve().parent / "schema" / "project.schema.json"
SCHEMA_VERSION = 1

# The proven default look (80+ reels): Montserrat SemiBold 105 px on 1080x1920, max 3 words on one
# line, white with a solid black outline and no translucent shadow. position 0.75 centres the line at
# y 1440, so its bottom sits at ~y 1495 = his 425 px bottom margin, clear of the chin.
DEFAULT_CAPTION_STYLE = {"preset": "bold-lower", "font": "Montserrat SemiBold", "size": 105,
                         "maxWords": 3, "case": "upper", "color": "#FFFFFF", "outline": 8,
                         "outlineColor": "#000000", "shadow": 0, "position": 0.75}


def now_iso() -> str:
    return _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat()


def slugify(text: str, fallback: str = "video") -> str:
    norm = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", norm).strip("-").lower()
    return slug[:60].strip("-") or fallback


def read_json(path: Path):
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def write_text(path: Path, text: str) -> None:
    """Durable UTF-8 write via a unique, exclusively opened file in the destination folder."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n",
                                         dir=path.parent, suffix=".tmp", delete=False) as fh:
            tmp = Path(fh.name)
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        _replace_with_retry(tmp, path)
        _fsync_dir(path.parent)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def write_json(path: Path, data, indent: int = 2) -> None:
    """Atomic UTF-8 JSON write with LF newlines."""
    write_text(path, json.dumps(data, indent=indent, ensure_ascii=False) + "\n")


# Windows refuses to rename over a file another process has open without delete sharing (WinError 5 or 32),
# as a virus scanner, a sync tool or an editor can hold project.json for a moment. Retry for about 7 s, the
# same window as the app's renameWithRetry (app/src/main/store.ts) and the AI's writeFileAtomic, then give up
# without leaving the temp file behind.
_REPLACE_TRIES = 40


def _replace_with_retry(tmp: Path, path: Path) -> None:
    import time
    try:
        for attempt in range(_REPLACE_TRIES + 1):
            try:
                os.replace(tmp, path)
                return
            except PermissionError:
                if attempt == _REPLACE_TRIES:
                    raise
                time.sleep(min(0.25, 0.01 + attempt * 0.01))
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _fsync_dir(d: Path) -> None:
    """Make the rename itself durable (POSIX). Windows cannot fsync a directory handle: no-op."""
    if os.name == "nt":
        return
    try:
        fd = os.open(str(d), os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def new_project(title: str, slug: Optional[str] = None) -> dict:
    t = now_iso()
    return {
        "schemaVersion": SCHEMA_VERSION,
        "id": str(uuid.uuid4()),
        "title": title or "My video",
        "slug": slug or slugify(title),
        "createdAt": t, "updatedAt": t, "version": 0,
        "format": {"width": 1080, "height": 1920, "fps": 30},
        "sources": [],
        "transcript": None,
        "cut": {"keep": [], "gapCap": cutmod.GAP_CAP, "minSaving": cutmod.MIN_SAVING},
        "captions": {"enabled": True, "style": dict(DEFAULT_CAPTION_STYLE), "corrections": []},
        "music": {"enabled": False, "track": None, "startAt": 0.0, "level": "under-voice",
                  "automation": [], "fadeOut": 1.5},
        "broll": [],
        "zooms": [],
        "cover": {"atSourceTime": None, "source": None, "text": None},
        "post": {"caption": "", "hashtags": [], "keywords": []},
        "notes": [],
    }


_VALIDATOR = None


def _validator():
    global _VALIDATOR
    if _VALIDATOR is None:
        try:
            import jsonschema
        except ImportError as exc:
            raise EngineError("SCHEMA_UNAVAILABLE", "Missing project schema validator",
                              "Reinstall Reel Editor to restore its project validator.") from exc
        schema = read_json(SCHEMA_PATH)
        cls = jsonschema.validators.validator_for(schema)
        _VALIDATOR = cls(schema)
    return _VALIDATOR


def validate(proj: dict) -> list:
    """List of human-readable schema problems (empty = valid)."""
    v = _validator()
    problems = []
    try:
        json.dumps(proj, allow_nan=False)
    except (ValueError, TypeError, OverflowError):
        return ["(root): project fields must contain valid JSON values and finite numbers"]
    for err in sorted(v.iter_errors(proj), key=lambda e: list(e.absolute_path)):
        where = "/".join(str(p) for p in err.absolute_path) or "(root)"
        problems.append(f"{where}: {err.message}")
    if not problems:
        ids = [src["id"] for src in proj["sources"]]
        if len(set(ids)) != len(ids):
            problems.append("sources: duplicate source id")
    return problems


def project_file(project_dir: Path) -> Path:
    return Path(project_dir) / "project.json"


def load(project_dir: Path, check: bool = True) -> dict:
    safepath.check_project_dirs(project_dir)
    pf = project_file(project_dir)
    if pf.is_symlink():
        raise EngineError("UNSAFE_PATH", "Refusing linked project.json", safepath.USER_MESSAGE)
    if not pf.exists():
        raise EngineError("NO_PROJECT", f"no project.json in {project_dir}",
                          "I couldn't find this video's project. It may have been moved.")
    try:
        proj = read_json(pf)
    except (ValueError, UnicodeDecodeError) as exc:
        raise EngineError("BAD_PROJECT", f"project.json is not valid JSON: {exc}",
                          "This video's project file is damaged. Try opening an earlier version.")
    if check:
        problems = validate(proj)
        if problems:
            raise EngineError("BAD_PROJECT", "project.json failed validation: " + "; ".join(problems[:8]),
                              "This video's edit has a mistake in it. Try undoing the last change.")
    return proj


def save(project_dir: Path, proj: dict, touch: bool = True) -> None:
    if touch:
        proj["updatedAt"] = now_iso()
    problems = validate(proj)
    if problems:
        raise EngineError("BAD_PROJECT", "refusing to save an invalid project: " + "; ".join(problems[:8]),
                          "Something went wrong saving your edit. Please try again.")
    write_json(project_file(project_dir), proj)


def edit_signature(proj: dict) -> str:
    """The parts of a project that change the rendered video (not bookkeeping fields)."""
    p = copy.deepcopy(proj)
    for key in ("updatedAt", "version", "notes", "post", "createdAt"):
        p.pop(key, None)
    return json.dumps(p, sort_keys=True, ensure_ascii=False)


# --- transcript ---------------------------------------------------------------------------------

TRANSCRIPT_REL = "work/transcript.json"


def transcript_path(project_dir: Path, proj: Optional[dict] = None) -> Path:
    """Always <project>/work/transcript.json. `transcript.file` in project.json is informational:
    it used to be joined unchecked and then WRITTEN by transcribe."""
    path = safepath.check_directory(project_dir, "work") / "transcript.json"
    if path.is_symlink():
        raise EngineError("UNSAFE_PATH", "Refusing linked transcript", safepath.USER_MESSAGE)
    return path


def load_transcript(project_dir: Path, proj: dict) -> dict:
    tp = transcript_path(project_dir, proj)
    if not tp.exists():
        raise EngineError("NO_TRANSCRIPT", f"missing {tp}",
                          "I need to listen to your video first. Run the transcription step.")
    try:
        data = read_json(tp)
        if not isinstance(data, dict) or not isinstance(data.get("words"), list):
            raise ValueError("Expected a list of words")
        sources = {s["id"] for s in proj["sources"]}
        seen = set()
        for i, word in enumerate(data["words"]):
            if not isinstance(word, dict):
                raise ValueError(f"Invalid word at index {i}")
            wid, sid = word.get("id"), word.get("source")
            start, end = word.get("s"), word.get("e")
            if (not isinstance(wid, str) or not re.fullmatch(r"w[0-9]+", wid) or wid in seen
                    or not isinstance(sid, str) or sid not in sources
                    or not isinstance(word.get("w"), str)
                    or not all(type(t) in (int, float) and math.isfinite(t) for t in (start, end))
                    or start < 0 or end < start):
                raise ValueError(f"Invalid word, source or timestamp at index {i}")
            seen.add(wid)
    except (ValueError, OverflowError) as exc:
        raise EngineError("BAD_TRANSCRIPT", f"Invalid transcript: {exc}",
                          "This transcript is damaged. Transcribe the video again to repair it.") from exc
    if not data["words"]:
        raise EngineError("NO_SPEECH", "transcript has no words",
                          "I couldn't hear anyone talking in this video. Try a different take.")
    return data


def source_meta(proj: dict) -> dict:
    return {s["id"]: {"duration": s.get("duration") or 0.0, "fps": s.get("fps") or 30.0,
                      "path": s["path"]} for s in proj.get("sources", [])}


def source_path(project_dir: Path, src: dict, root: Optional[Path] = None) -> Path:
    """A source's real path; must be inside the project's media/ or work/ (or root/Library)."""
    return safepath.safe_resolve(project_dir, src["path"], root=root, what=f"source {src.get('id')}")


def timeline(project_dir: Path, proj: dict, words: Optional[list] = None) -> cutmod.Timeline:
    """The project's cut on the output clock. Every word anchor maps through this."""
    if words is None:
        words = load_transcript(project_dir, proj)["words"]
    c = proj.get("cut") or {}
    keep = c.get("keep") or []
    if not keep:
        raise EngineError("EMPTY_CUT", "cut.keep is empty",
                          "There's nothing in the edit yet. Let me pick your takes first.")
    return cutmod.build_timeline(words, keep, source_meta(proj),
                                 gap_cap=float(c.get("gapCap", cutmod.GAP_CAP)),
                                 min_saving=float(c.get("minSaving", cutmod.MIN_SAVING)))


def _anchor_slots(proj: dict):
    """Every (container, key, role) in a project that holds a word id. role: 'from' | 'to'."""
    for r in (proj.get("cut") or {}).get("keep") or []:
        yield r, "from", "from"
        yield r, "to", "to"
    for b in proj.get("broll") or []:
        if isinstance(b.get("anchor"), dict):
            yield b["anchor"], "from", "from"
            yield b["anchor"], "to", "to"
    for z in proj.get("zooms") or []:
        if isinstance(z.get("anchor"), dict):
            yield z["anchor"], "from", "from"
            yield z["anchor"], "to", "to"
    for a in ((proj.get("music") or {}).get("automation") or []):
        yield a, "fromWord", "from"
        yield a, "toWord", "to"
    for h in ((proj.get("captions") or {}).get("hidden") or []):
        yield h, "from", "from"
        yield h, "to", "to"


def remap_anchors(proj: dict, old_words: list, new_words: list) -> int:
    """After a re-transcription, point any anchor whose word id vanished at the nearest new word in
    time (same source): a range start moves to the first word starting at/after it, a range end to
    the last word ending at/before it. Returns how many anchors moved."""
    new_ids = {w["id"] for w in new_words}
    old = {w["id"]: w for w in old_words}
    by_src: dict = {}
    for w in new_words:
        by_src.setdefault(w["source"], []).append(w)
    moved = 0
    for holder, key, role in _anchor_slots(proj):
        wid = holder.get(key)
        if not wid or wid in new_ids or wid not in old:
            continue
        o = old[wid]
        cands = by_src.get(o["source"]) or new_words
        if role == "from":
            after = [w for w in cands if w["s"] >= o["s"] - 0.05]
            pick = after[0] if after else cands[-1]
        else:
            before = [w for w in cands if w["e"] <= o["e"] + 0.05]
            pick = before[-1] if before else cands[0]
        holder[key] = pick["id"]
        moved += 1
    return moved


def anchor_span(tl: cutmod.Timeline, anchor: dict, lead_in: float = 0.0):
    """{from,to} word anchor -> (t0, t1) output seconds."""
    t0 = tl.word_out_time(anchor["from"]) - (lead_in or 0.0)
    t1 = tl.word_out_end(anchor["to"])
    t0 = max(0.0, min(t0, tl.duration))
    t1 = max(t0, min(t1, tl.duration))
    return t0, t1
