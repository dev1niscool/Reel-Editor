"""Offline engine contract. Nothing here needs an external server, token or model."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import types
import urllib.request

import pytest

from reelengine import cli, project, transcribe
from reelengine.proto import EngineError

ENGINE = Path(__file__).resolve().parents[1]


def block_network(*args, **kwargs):
    pytest.fail("An offline command tried to use the network")


@pytest.fixture
def offline(tmp_path, monkeypatch):
    monkeypatch.setenv("REELENGINE_MODELS", str(tmp_path / "models"))
    monkeypatch.setattr(socket.socket, "connect", block_network)
    monkeypatch.setattr(socket, "getaddrinfo", block_network)
    monkeypatch.setattr(urllib.request, "urlopen", block_network)


def test_commands_are_local_except_for_explicit_model_setup():
    # A positive allow-list catches any newly introduced media downloader.
    commands = set(cli.build_parser()._subparsers._group_actions[0].choices)
    assert commands == {
        "doctor", "download-model", "probe", "init", "classify", "analyze", "autocut",
        "attach", "anim-context", "cover", "cover-candidates", "frames", "captions",
        "analyze-music", "song-info", "render", "transcribe", "verify",
    }


def test_engine_dependency_pins():
    pins = (ENGINE / "requirements.txt").read_text().splitlines()
    assert "av==18.1.1" in pins  # 18.1.0 was withdrawn for a double free
    assert not any(line.lower().startswith("yt-") for line in pins)


def test_speech_model_pins_cover_only_recognized_files():
    manifest = json.loads((ENGINE / "reelengine/models/speech-models.json").read_text())
    assert {transcribe.DEFAULT_MODEL, transcribe.MULTILINGUAL_MODEL} <= manifest.keys()
    for name, spec in manifest.items():
        assert re.fullmatch("[a-z0-9.-]+", name) and not name.startswith(".")
        assert re.fullmatch(r"(Systran|mobiuslabsgmbh)/faster-[a-z0-9.-]+", spec["repo"])
        assert re.fullmatch("[a-f0-9]{40}", spec["revision"])
        files = set(spec["files"])
        assert {"model.bin", "config.json", "tokenizer.json"} <= files
        assert len(files & {"vocabulary.json", "vocabulary.txt"}) == 1
        assert files <= {"model.bin", "config.json", "tokenizer.json", "vocabulary.txt",
                         "vocabulary.json", "preprocessor_config.json"}
        for item in spec["files"].values():
            assert item["size"] > 0 and re.fullmatch("[a-f0-9]{64}", item["sha256"])


@pytest.mark.parametrize("name", ["../my-model", "models/name", r"\\server\share", ".",
                                  "https://invalid.example/model", "unknown", "C:/test"])
def test_model_identifier_cannot_be_a_path_or_url(offline, name):
    assert not transcribe.model_present(name)
    for action in [transcribe.model_dir, transcribe.require_model, transcribe.download_model]:
        with pytest.raises(EngineError) as exc:
            action(name)
        assert exc.value.code == "BAD_MODEL"


def test_missing_model_never_triggers_download(offline, tmp_path, monkeypatch):
    p = project.new_project("Offline")
    p["sources"] = [{"id": "s1", "path": "media/clip.mp4"}]
    project.save(tmp_path, p)
    monkeypatch.setattr(transcribe, "download_model", block_network)
    with pytest.raises(EngineError) as exc:
        transcribe.run(tmp_path)
    assert exc.value.code == "MODEL_MISSING"


@pytest.fixture
def model(offline, monkeypatch):
    blobs = {"model.bin": b"model", "config.json": b"{}", "vocabulary.txt": b"words",
             "tokenizer.json": b'{"tokenizer": "local only"}'}
    spec = {"files": {name: {"size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                      for name, data in blobs.items()}, "repo": "Systran/faster-whisper-tiny.en",
            "revision": "a" * 40}
    monkeypatch.setitem(transcribe.MODELS, "tiny.en", spec)
    folder = transcribe.model_dir("tiny.en")
    folder.mkdir(parents=True)
    for name, data in blobs.items():
        (folder / name).write_bytes(data)
    return folder


def test_incomplete_tokenizer_never_falls_back_to_hub(model):
    (model / "tokenizer.json").unlink()
    assert not transcribe.model_present("tiny.en")
    with pytest.raises(EngineError) as error:
        transcribe.load_model("tiny.en", prefer="cpu")
    assert error.value.code == "MODEL_MISSING"


@pytest.mark.parametrize("name", ["model.bin", "config.json", "tokenizer.json", "vocabulary.txt"])
def test_tampered_existing_file_fails_closed_before_native_load(model, name):
    path = model / name
    path.write_bytes(b"Z" * path.stat().st_size)
    with pytest.raises(EngineError) as error:
        transcribe.load_model("tiny.en", prefer="cpu")
    assert error.value.code == "MODEL_CORRUPT"


def test_unpinned_shadow_configuration_is_rejected(model):
    (model / "preprocessor_config.json").write_text("{}")
    with pytest.raises(EngineError) as error:
        transcribe.require_model("tiny.en")
    assert error.value.code == "MODEL_CORRUPT"


def test_symlinked_model_is_neither_loaded_nor_overwritten(tmp_path, model):
    moved = tmp_path / "elsewhere"
    model.rename(moved)
    try:
        model.symlink_to(moved, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks unavailable")
    for action in (transcribe.require_model, transcribe.download_model):
        with pytest.raises(EngineError):
            action("tiny.en")
    assert (moved / "model.bin").read_bytes() == b"model"


def test_ready_model_checks_offline_and_disables_telemetry(model, monkeypatch):
    assert transcribe.download_model("tiny.en")["downloaded"] is False
    events = []
    monkeypatch.setitem(sys.modules, "onnxruntime",
                        types.SimpleNamespace(disable_telemetry_events=lambda: events.append("disabled")))

    def whisper(path, **kwargs):
        assert Path(path) == model and kwargs["local_files_only"] is True
        for name in ("HF_HUB_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "HF_HUB_DISABLE_IMPLICIT_TOKEN",
                     "HF_HUB_DISABLE_XET", "DO_NOT_TRACK", "ORT_DISABLE_TELEMETRY"):
            assert os.environ[name] == "1"
        assert os.environ["UCX_VFS_ENABLE"] == "n"
        events.append("loaded")
        return object()

    monkeypatch.setitem(sys.modules, "faster_whisper", types.SimpleNamespace(WhisperModel=whisper))
    transcribe.load_model("tiny.en", prefer="cpu")
    assert events == ["disabled", "loaded"]


@pytest.mark.skipif(sys.platform != "linux" or not shutil.which("strace"),
                    reason="native connection check requires Linux strace")
def test_voice_activity_detector_makes_no_native_network_attempts(tmp_path):
    """A Python socket mock misses native ONNXRuntime clients. Deny and record even failed calls."""
    trace = tmp_path / "network.log"
    program = """
import reelengine
import onnxruntime
onnxruntime.disable_telemetry_events()
import numpy as np
from faster_whisper.vad import get_vad_model
get_vad_model()(np.zeros(51200, dtype=np.float32))
"""
    env = dict(os.environ, ORT_DISABLE_TELEMETRY="0", UCX_VFS_ENABLE="y", NO_PROXY="", no_proxy="")
    for name in ("http_proxy", "https_proxy", "all_proxy"):
        env[name] = env[name.upper()] = "http://127.0.0.1:9"
    result = subprocess.run(
        ["strace", "-f", "-qq", "-e", "trace=connect", "-e", "inject=connect:error=ENETUNREACH",
         "-o", str(trace), sys.executable, "-c", program],
        cwd=ENGINE, env=env, capture_output=True, text=True, timeout=90, check=False,
    )
    if "ptrace" in result.stderr and "Operation not permitted" in result.stderr:
        pytest.skip("This host disallows strace")
    assert result.returncode == 0, result.stderr
    calls = trace.read_text()
    assert "AF_INET" not in calls
    assert "/ucx/vfs.sock" not in calls


def test_diagnostics_reports_corrupted_model(model, monkeypatch):
    from reelengine import doctor
    monkeypatch.setenv("REELENGINE_MODEL", "tiny.en")
    (model / "model.bin").write_bytes(b"bogus")
    checks = doctor.run()["checks"]
    item = next(c for c in checks if c["name"] == "speech model")
    assert item["ok"] is False and "integrity" in item["detail"].lower()


def test_detector_rejects_tampered_face_weights(tmp_path, monkeypatch):
    from reelengine import placement
    assert placement.yunet_verified()
    fake = tmp_path / "fake.onnx"
    fake.write_bytes(b"X" * placement.YUNET_MODEL.stat().st_size)
    monkeypatch.setattr(placement, "YUNET_MODEL", fake)
    assert not placement.yunet_verified()


def test_explicit_installer_uses_pinned_public_url_without_credentials(model, monkeypatch):
    monkeypatch.setenv("HF_TOKEN", "test-value-should-not-be-sent")
    monkeypatch.setenv("HF_ENDPOINT", "https://invalid.example")
    requests = []

    def intercept(request):
        requests.append(request)
        raise OSError("offline")

    (model / "tokenizer.json").unlink()
    monkeypatch.setattr(transcribe, "_open_model", intercept)
    with pytest.raises(EngineError) as err:
        transcribe.download_model("tiny.en")
    assert err.value.code == "OFFLINE"
    assert len(requests) == 1
    request = requests[0]
    expected = "https://huggingface.co/Systran/faster-whisper-tiny.en/resolve/" + "a" * 40
    assert request.full_url == expected + "/tokenizer.json"
    assert request.data is None and set(request.headers) == {"User-agent"}
    assert "test-value-should-not-be-sent" not in str(request.headers)


def test_cuda_check_isolated_from_current_folder_and_user_site(tmp_path, monkeypatch):
    def checked(command, **kwargs):
        assert command[:3] == [sys.executable, "-I", "-c"]
        return subprocess.CompletedProcess(command, 0, stdout="CUDA_OK", stderr="")

    monkeypatch.setattr(transcribe.subprocess, "run", checked)
    assert transcribe.cuda_selftest(str(tmp_path))


@pytest.mark.parametrize("url", ["http://huggingface.co/model", "https://evil.invalid/file",
                                  "https://huggingface.co.example/file", "https://127.0.0.1/a",
                                  "file:///a", "https://user:pass@huggingface.co/a",
                                  "https://huggingface.co:8000/a"])
def test_model_redirects_refuse_other_origins(offline, url):
    request = urllib.request.Request("https://huggingface.co/model")
    with pytest.raises(EngineError) as exc:
        transcribe.ModelRedirects().redirect_request(request, None, 302, "Found", {}, url)
    assert exc.value.code == "UNSAFE_DOWNLOAD"
