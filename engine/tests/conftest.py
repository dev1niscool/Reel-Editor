import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def mkwords(spec, source="s1", start_id=0):
    """[(start, end, text), ...] -> transcript words with ids."""
    return [{"id": f"w{start_id + i}", "source": source, "s": s, "e": e, "w": w}
            for i, (s, e, w) in enumerate(spec)]


def sentence_words(text, t0, source="s1", start_id=0, word_dur=0.30, gap=0.05):
    out, t = [], t0
    for i, tok in enumerate(text.split()):
        out.append({"id": f"w{start_id + i}", "source": source, "s": round(t, 3),
                    "e": round(t + word_dur, 3), "w": tok})
        t += word_dur + gap
    return out


import os as _os

import pytest as _pytest


@_pytest.fixture
def heic_sample():
    """A solid 64×48 test image, RGB (200, 30, 40), encoded once with
    pillow-heif 1.9.0 at quality 90. The app uses a decode-only library.
    """
    import importlib.util

    if not any(importlib.util.find_spec(name) for name in ("pi_heif", "pillow_heif")):
        _pytest.skip("No HEIC decoder installed")
    return (Path(__file__).parent / "samples" / "red.heic").read_bytes()


@_pytest.fixture(autouse=True, scope="session")
def _engine_test_read_dirs(tmp_path_factory):
    """Allow projects to share synthetic media stored in the test folder."""
    repo = Path(__file__).resolve().parents[2]
    dirs = [str(tmp_path_factory.getbasetemp()), str(repo / "testdata")]
    for env in ("REELENGINE_TEST_TAKES", "REELENGINE_TEST_MUSIC"):
        if _os.environ.get(env):
            dirs.append(_os.environ[env])
    old = {k: _os.environ.get(k) for k in ("REELENGINE_EXTRA_READ_DIRS",)}
    _os.environ["REELENGINE_EXTRA_READ_DIRS"] = _os.pathsep.join(dirs)
    yield
    for k, v in old.items():
        if v is None:
            _os.environ.pop(k, None)
        else:
            _os.environ[k] = v


@_pytest.fixture(autouse=True, scope="session")
def _engine_test_cache(tmp_path_factory):
    """The song-analysis cache (music.analyze_track_cached) goes to a temp folder, never the user's."""
    old = _os.environ.get("REELENGINE_CACHE_DIR")
    _os.environ["REELENGINE_CACHE_DIR"] = str(tmp_path_factory.mktemp("engine-cache"))
    yield
    if old is None:
        _os.environ.pop("REELENGINE_CACHE_DIR", None)
    else:
        _os.environ["REELENGINE_CACHE_DIR"] = old
