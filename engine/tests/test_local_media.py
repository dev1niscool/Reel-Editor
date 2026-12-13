"""Exercise the same local-file boundaries with bundled and system FFmpeg."""
from __future__ import annotations

import shutil
from types import SimpleNamespace
import wave

import pytest
from PIL import Image

from conftest import mkwords
from reelengine import attach, broll, classify, cli, compose_util, frames, music, probe, project, render, safepath, tools
from reelengine.proto import EngineError


@pytest.mark.parametrize("name", [
    "http://example.invalid/a.mp4", "https://example.invalid/a", "file://server/b",
    "concat:file:a|http:%2f%2fexample.invalid/b", "pipe:4", "//server/a", r"\\server\a", r"\\?\C:\a",
])
def test_no_schemes_or_shares_as_file_arguments(name):
    with pytest.raises(EngineError) as error:
        tools.local_input(name)
    assert error.value.code == "UNSAFE_PATH"


def test_each_input_forces_local_protocol_and_media_container(tmp_path):
    path = tmp_path / "-Tête 1.mp4"
    args = tools.local_input(path)
    assert args[-2:] == ["-i", str(path)]
    assert args[args.index("-protocol_whitelist") + 1] == "file"
    formats = args[args.index("-format_whitelist") + 1].split(",")
    assert {"mov", "mp4", "matroska", "webm", "wav", "mp3", "png_pipe"} <= set(formats)
    assert not {"concat", "hls", "dash", "rtsp", "sdp", "aviSynth", "svg_pipe"} & set(formats)


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")
def test_real_decoders_refuse_playlist_disguised_as_media(tmp_path):
    wavefile = tmp_path / "speech.wav"
    with wave.open(str(wavefile), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(b"\0\0" * 16000)
    manifest = tmp_path / "contains-a-playlist.mp4"
    manifest.write_text("ffconcat version 1.0\nfile 'speech.wav'\n")
    assert probe.probe(wavefile)["duration"] == 1.0
    assert len(music.decode(wavefile, sr=16000)) == 16000
    for decoder in (probe.probe, compose_util.probe, music.decode):
        with pytest.raises(EngineError):
            decoder(manifest)


def test_allowed_picture_decoders_do_not_include_documents_or_scripts(tmp_path, monkeypatch):
    picture = tmp_path / "photo.png"
    Image.new("RGB", (64, 64), "white").save(picture)
    real_open = Image.open
    calls = []

    def checked(path, *args, **kwargs):
        allowed = kwargs.get("formats")
        assert allowed and "PNG" in allowed and "EPS" not in allowed
        calls.append(path)
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr(Image, "open", checked)
    assert compose_util.open_image(picture).size == (64, 64)
    assert attach._open_picture(picture, ".png")[0].size == (64, 64)
    assert calls == [picture, picture]


@pytest.mark.parametrize("folder", ["work", "media", "versions"])
def test_linked_reserved_folder_is_rejected(tmp_path, monkeypatch, folder):
    monkeypatch.delenv("REELENGINE_EXTRA_READ_DIRS", raising=False)
    base = tmp_path / "project"
    outside = tmp_path / "outside"
    outside.mkdir()
    project.save(base, project.new_project("Project"))
    try:
        (base / folder).symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks unavailable")
    with pytest.raises(EngineError) as error:
        project.load(base)
    assert error.value.code == "UNSAFE_PATH"
    with pytest.raises(EngineError):
        safepath.safe_resolve(base, f"{folder}/input.mp4", write=folder == "versions")
    assert not list(outside.iterdir())


def test_linked_scratch_output_cannot_overwrite_source(tmp_path):
    media = tmp_path / "source.mp4"
    media.write_bytes(b"original")
    target = tmp_path / "work/render/export.mp4.part"
    target.parent.mkdir(parents=True)
    try:
        target.hardlink_to(media)
    except OSError:
        pytest.skip("hardlinks unavailable")
    with pytest.raises(EngineError):
        tools.local_output(target)
    assert media.read_bytes() == b"original"


def test_render_cache_link_cannot_be_loaded_by_ffmpeg_or_written_by_pillow(tmp_path):
    ctx = SimpleNamespace(work=tmp_path / "work")
    media = tmp_path / "clip.mp4"
    media.write_bytes(b"original")
    tmp = compose_util.layers_dir(ctx) / "graphic.part.png"
    try:
        tmp.symlink_to(media)
    except OSError:
        pytest.skip("symlinks unavailable")
    with pytest.raises(EngineError):
        tools.local_input(tmp)
    with pytest.raises(EngineError):
        broll._save_png(Image.new("RGB", (24, 24)), ctx, "graphic")
    assert media.read_bytes() == b"original"


def test_directory_cannot_be_used_as_media_file(tmp_path):
    with pytest.raises(EngineError):
        tools.local_input(tmp_path)


def test_linked_copy_destination_cannot_write_outside(tmp_path, monkeypatch):
    src = tmp_path / "source.mp4"
    src.write_bytes(b"original")
    outside = tmp_path / "outside"
    dest = tmp_path / "future.mp4"
    try:
        dest.symlink_to(outside)
    except OSError:
        pytest.skip("symlinks unavailable")
    monkeypatch.setenv("REELENGINE_LINK_MEDIA", "0")
    with pytest.raises(EngineError):
        tools.safe_copy(src, dest)
    assert not outside.exists()


@pytest.mark.parametrize("name", ["https://invalid.example/take", "pipe:2", "a\nb.mp4", "ftp:/remote"])
def test_project_validation_excludes_remote_names_and_controls(name):
    p = project.new_project("Test")
    p["sources"] = [{"id": "s1", "path": name}]
    assert project.validate(p)
    assert safepath.unsafe_reason(name)


def test_project_validation_fails_closed_on_invalid_numbers_or_missing_schema_checker(monkeypatch):
    import sys
    p = project.new_project("Test")
    p["breakpoints"] = [float("nan")]
    assert project.validate(p)
    monkeypatch.setattr(project, "_VALIDATOR", None)
    monkeypatch.setitem(sys.modules, "jsonschema", None)
    with pytest.raises(EngineError) as error:
        project.validate(project.new_project("Test"))
    assert error.value.code == "SCHEMA_UNAVAILABLE"


@pytest.mark.parametrize("edit", [
    {"s": float("nan")}, {"e": float("inf")}, {"e": -1.0}, {"s": 1.75}, {"e": True},
    {"source": "s2"}, {"id": "w0"}, {"id": "../word"}, {"w": 1}, {"source": []},
])
def test_invalid_transcript_cannot_reach_timeline_or_filter_graph(tmp_path, edit):
    p = project.new_project("Test")
    p["sources"] = [{"id": "s1", "path": "media/demo.mp4"}]
    words = mkwords([(0.0, 0.2, "One"), (0.5, 1.0, "Two")])
    words[1].update(edit)
    project.write_json(project.transcript_path(tmp_path), {"words": words})
    with pytest.raises(EngineError) as error:
        project.load_transcript(tmp_path, p)
    assert error.value.code == "BAD_TRANSCRIPT"


@pytest.mark.parametrize("relative", ["project.json", "work/transcript.json"])
def test_json_symlink_outside_project_is_never_opened(tmp_path, relative):
    p = project.new_project("Test")
    p["sources"] = [{"id": "s1", "path": "media/demo.mp4"}]
    where = tmp_path / "p"
    actual = tmp_path / "other.json"
    linked = where / relative
    linked.parent.mkdir(parents=True)
    project.write_json(actual, p if relative == "project.json" else {"words": mkwords([(0.0, 0.2, "One")])})
    try:
        linked.symlink_to(actual)
    except OSError:
        pytest.skip("symlinks unavailable")
    with pytest.raises(EngineError) as error:
        if relative == "project.json":
            project.load(where)
        else:
            project.load_transcript(where, p)
    assert error.value.code == "UNSAFE_PATH"


def test_frames_skip_linked_versions_and_cannot_write_outside_the_project(tmp_path, monkeypatch):
    p = tmp_path / "project"
    outside = tmp_path / "outside"
    outside.mkdir()
    media = outside / "export.mp4"
    media.write_bytes(b"source")
    (p / "versions").mkdir(parents=True)
    (p / "work").mkdir()
    try:
        (p / "versions/v1").symlink_to(outside, target_is_directory=True)
        (p / "work/frames").symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks unavailable")
    assert render.latest_render(p) is None
    monkeypatch.setattr(probe, "probe", lambda *a, **kw: {"duration": 2.0})
    monkeypatch.setattr(tools, "text_run", lambda *a, **kw: pytest.fail("unexpected frame write"))
    with pytest.raises(EngineError) as error:
        frames.run(p, [0.1], file=media)
    assert error.value.code == "UNSAFE_PATH"
    assert list(outside.iterdir()) == [media]


def test_library_analysis_cannot_read_linked_files_or_directories(tmp_path, monkeypatch):
    root = tmp_path / "root"
    lib = root / "Library"
    songs = lib / "Music"
    songs.mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    file = outside / "song.wav"
    file.write_bytes(b"private")
    args = SimpleNamespace(root=str(root), library=True, project=None, track=None, file=None)
    monkeypatch.setattr(cli, "_music_features", lambda p: pytest.fail("unexpected read"))
    try:
        (songs / "linked.wav").symlink_to(file)
    except OSError:
        pytest.skip("symlinks unavailable")
    assert cli.cmd_analyze_music(args)["songs"] == []
    songs.rename(lib / "old")
    songs.symlink_to(outside, target_is_directory=True)
    with pytest.raises(EngineError):
        cli.cmd_analyze_music(args)
    args.library = False
    args.track = "Library/Music/song.wav"
    with pytest.raises(EngineError):
        cli.cmd_analyze_music(args)


def test_cover_source_identifier_cannot_contain_a_path():
    p = project.new_project("Test")
    p["cover"]["source"] = "../../outside"
    assert project.validate(p)


@pytest.mark.parametrize("move", [False, True])
def test_import_retries_a_name_reserved_concurrently(tmp_path, monkeypatch, move):
    root = tmp_path / "root"
    src = tmp_path / "track.wav"
    src.write_bytes(b"new")
    other = root / "Library/Music/track.wav"
    real = tools.unique_path

    def race(path):
        dest = real(path)
        if dest == other:
            other.write_bytes(b"already reserved")
        return dest

    monkeypatch.setattr(tools, "unique_path", race)
    monkeypatch.setattr(probe, "probe", lambda path: {"kind": "music"})
    result = classify.run(root, [src], move=move)["files"][0]
    assert other.read_bytes() == b"already reserved"
    assert result["relative"] == "Library/Music/track (2).wav"
    assert (other.parent / "track (2).wav").read_bytes() == b"new"
    assert src.exists() is not move


def test_library_import_respects_dangling_links_and_keeps_source_if_copy_fails(tmp_path, monkeypatch):
    root = tmp_path / "root"
    directory = classify.ensure_library(root) / "Music"
    src = tmp_path / "track.wav"
    src.write_bytes(b"new")
    future = tmp_path / "outside"
    linked = directory / src.name
    try:
        linked.symlink_to(future)
    except OSError:
        pytest.skip("symlinks unavailable")
    monkeypatch.setattr(probe, "probe", lambda path: {"kind": "music"})

    def fail(source, target, *args, **kwargs):
        target.write(b"partial")
        raise OSError("disk full")

    monkeypatch.setattr(shutil, "copyfileobj", fail)
    result = classify.run(root, [src], move=True)["files"][0]
    assert result["status"] == "error"
    assert linked.is_symlink() and not future.exists()
    assert src.read_bytes() == b"new" and list(directory.iterdir()) == [linked]
