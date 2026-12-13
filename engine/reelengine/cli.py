"""`python -m reelengine <command> ...` -- the engine CLI (docs/architecture.md section 4).

stdout carries JSON lines only (progress / done / error); everything else goes to stderr.
Exit code 0 on done, 1 on error.
"""
from __future__ import annotations

import argparse
import sys
import traceback
from pathlib import Path

from . import proto, safepath
from .proto import EngineError, progress


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        raise EngineError("BAD_ARGS", f"{self.prog}: {message}",
                          "Reel Editor sent the engine a request it didn't understand. "
                          "Please try again or reinstall the app.")


def _project(args) -> Path:
    if not args.project:
        raise EngineError("BAD_ARGS", "--project is required",
                          "Reel Editor didn't say which video to work on. Please try again.")
    return Path(args.project)


def cmd_probe(args):
    from . import probe
    return probe.probe(Path(args.file))


def cmd_classify(args):
    from . import classify
    return classify.run(Path(args.root) if args.root else None, [Path(f) for f in args.files],
                        move=args.move)


def cmd_init(args):
    from . import init as initmod
    return initmod.run(_project(args), args.title, [Path(f) for f in args.files], slug=args.slug)


def cmd_transcribe(args):
    from . import transcribe
    return transcribe.run(_project(args), model_name=args.model, language=args.language,
                          prompt=args.prompt, device=args.device)


def cmd_download_model(args):
    from . import transcribe
    return transcribe.download_model(args.name or transcribe.default_model())


def cmd_analyze(args):
    from . import analyze
    if getattr(args, "faces_only", False):
        return analyze.faces_only(_project(args))
    return analyze.run(_project(args))


def cmd_autocut(args):
    from . import analyze
    return analyze.autocut(_project(args), gap_cap=args.gap_cap)


def cmd_render(args):
    from . import render
    return render.run(_project(args), draft=args.draft, window=args.window,
                      root=Path(args.root) if args.root else None, verify=not args.no_verify,
                      first_look=args.first_look, music=args.music, cover=not args.no_cover)


def cmd_cover(args):
    from . import render
    return render.cover_only(_project(args), root=Path(args.root) if args.root else None)


def cmd_cover_candidates(args):
    from . import render
    moments = [float(t) for t in (args.at or "").split(",") if t.strip()]
    if not moments:
        raise EngineError("BAD_ARGS", "cover-candidates needs --at", "Reel Editor didn't say which moments to look at.")
    return render.cover_candidates(_project(args), moments, source=args.source,
                                   root=Path(args.root) if args.root else None)


def cmd_verify(args):
    from . import verify
    return verify.run(Path(args.file), expect_duration=args.expect_duration,
                      project_dir=Path(args.project) if args.project else None)


def cmd_frames(args):
    from . import frames
    times = [float(t) for t in args.times.split(",") if t.strip()]
    return frames.run(_project(args), times, file=Path(args.file) if args.file else None)


def cmd_captions(args):
    from . import captions
    return captions.write_for_project(_project(args))


def _music_features(p: Path) -> dict:
    """music.analyze_track, cached by the song's CONTENT across runs and paths
    (music.analyze_track_cached: one cache for the single-song and the --library calls)."""
    from . import music
    return music.analyze_track_cached(p)


def cmd_analyze_music(args):
    """Tempo, energy, mood, loudness curve and a suggested start point for a song. `file` may be a
    path or a Library/... reference (resolved against the Reel Editor root). `--library`: every song
    in Library/Music at once (one process; the AI listens to the whole library on each edit).
    Cached per file."""
    from . import tools
    root = tools.root_dir(args.root)
    if args.library:
        from .probe import AUDIO_EXT
        lib = safepath.check_directory(root, "Library/Music")
        files = sorted((f for f in lib.iterdir() if f.suffix.lower() in AUDIO_EXT
                        and not f.is_symlink() and f.is_file()), key=lambda f: f.name.lower()) if lib.is_dir() else []
        songs = []
        for n, f in enumerate(files):
            progress("music", 100 * n / max(1, len(files)), "Listening to your music", force=True)
            try:
                r = dict(_music_features(f))
            except EngineError as e:
                songs.append({"track": f"Library/Music/{f.name}", "error": e.user_message if hasattr(e, "user_message") else str(e)})
                continue
            songs.append({"track": f"Library/Music/{f.name}", **{k: r.get(k) for k in
                          ("duration", "bpm", "energy", "mood", "tags", "integratedLUFS", "dynamicRangeDb", "suggestedStartAt")}})
        return {"songs": songs}
    ref = args.file or args.track
    if not ref:
        raise EngineError("BAD_ARGS", "analyze-music needs a file", "Pick a song and try again.")
    p = safepath.local_path(ref)
    relative = str(ref).replace("\\", "/")
    if relative.startswith("Library/"):
        if safepath.unsafe_reason(relative):
            raise EngineError("UNSAFE_PATH", "Invalid library path", safepath.USER_MESSAGE)
        refpath = Path(relative)
        folder = safepath.check_directory(root, str(refpath.parent))
        p = safepath.safe_child(folder, refpath.name, "music")
    elif args.project and relative.startswith(("work/", "media/")):
        p = safepath.safe_resolve(Path(args.project), relative, what="music")
    elif not p.is_absolute() and not p.exists():
        cand = root / ref
        if args.project and not cand.exists():
            cand = Path(args.project) / ref
        p = cand
    if p.is_symlink():
        raise EngineError("UNSAFE_PATH", "Linked music file", safepath.USER_MESSAGE)
    if not p.is_file():
        raise EngineError("MUSIC_MISSING", f"no such song: {p}", "I can't find that song. Pick another one.")
    progress("music", 10, "Listening to the song", force=True)
    r = dict(_music_features(p))
    if args.no_beats:
        r.pop("beats", None)
    if not args.curve:
        r.pop("curve", None)
    return r


def cmd_song_info(args):
    from . import song_info
    return song_info.run(args.file)


def cmd_anim_context(args):
    """Free region above the eyebrows + word times for an animation over --from..--to (see
    broll.anim_context). The AI calls this before rendering an animation."""
    from . import broll, project as projmod, render, tools
    pdir = _project(args).resolve()
    proj = projmod.load(pdir)
    words = projmod.load_transcript(pdir, proj)["words"]
    tl = projmod.timeline(pdir, proj, words)
    ctx = render.make_ctx(pdir, proj, tl, True, tools.root_dir(args.root), pdir / "work" / "render")
    return broll.anim_context(ctx, args.word_from, args.word_to, args.duration)


def cmd_attach(args):
    """A picture, GIF or short clip attached to a note -> <project>/work/assets/attach-* + sidecar."""
    from . import attach
    return attach.run(_project(args), Path(args.file), name=args.name)


def cmd_doctor(args):
    from . import doctor
    return doctor.run()


def build_parser() -> argparse.ArgumentParser:
    p = _Parser(prog="reelengine", description="Reel Editor media engine")
    sub = p.add_subparsers(dest="command", parser_class=_Parser)

    def add(name, fn, help_):
        sp = sub.add_parser(name, help=help_)
        sp.set_defaults(fn=fn)
        sp.add_argument("--project", help="project folder")
        return sp

    sp = add("probe", cmd_probe, "describe a media file")
    sp.add_argument("file")
    sp = add("classify", cmd_classify, "sort dropped files into the Library")
    sp.add_argument("--root", help="Reel Editor root (default REELENGINE_ROOT or ~/Documents/Reel Editor)")
    sp.add_argument("--move", action="store_true", help="move instead of copy")
    sp.add_argument("files", nargs="+")
    sp = add("init", cmd_init, "create a project from raw takes")
    sp.add_argument("--title", default="My video")
    sp.add_argument("--slug")
    sp.add_argument("files", nargs="+")
    sp = add("transcribe", cmd_transcribe, "speech to words")
    sp.add_argument("--model")
    sp.add_argument("--language")
    sp.add_argument("--prompt")
    sp.add_argument("--device", choices=["auto", "cuda", "cpu"])
    sp = add("download-model", cmd_download_model, "download the speech model")
    sp.add_argument("--name")
    sp = add("analyze", cmd_analyze, "pauses, retakes, default cut")
    sp.add_argument("--faces-only", action="store_true", help="only the face track (no transcript needed)")
    sp = add("autocut", cmd_autocut, "write the deterministic default cut")
    sp.add_argument("--gap-cap", type=float)
    sp = add("render", cmd_render, "render project.json")
    sp.add_argument("--draft", action="store_true")
    sp.add_argument("--window", help="a:b output seconds")
    sp.add_argument("--root")
    sp.add_argument("--no-verify", action="store_true")
    sp.add_argument("--no-cover", action="store_true", help="skip cover.png (previews)")
    sp.add_argument("--first-look", action="store_true",
                    help="preview of the deterministic edit (default cut + captions) without saving it")
    sp.add_argument("--music", help="Library/... song for --first-look when the project has none")
    sp = add("cover-candidates", cmd_cover_candidates, "the best cover frame near each moment, as stills")
    sp.add_argument("--at", required=True, help="raw-take seconds t1,t2,...")
    sp.add_argument("--source")
    sp.add_argument("--root")
    sp = add("cover", cmd_cover, "render cover.png only")
    sp.add_argument("--root")
    sp = add("verify", cmd_verify, "check an mp4")
    sp.add_argument("file")
    sp.add_argument("--expect-duration", type=float)
    sp = add("frames", cmd_frames, "extract frames from the latest render")
    sp.add_argument("--times", required=True)
    sp.add_argument("--file")
    add("captions", cmd_captions, "write ASS, SRT and WebVTT for the current cut")
    add("doctor", cmd_doctor, "check the install")
    sp = add("anim-context", cmd_anim_context, "free region above the face + word times for an animation")
    sp.add_argument("--from", dest="word_from", required=True)
    sp.add_argument("--to", dest="word_to", required=True)
    sp.add_argument("--duration", type=float)
    sp.add_argument("--root")
    sp = add("attach", cmd_attach, "add a picture, GIF or short clip attached to a note")
    sp.add_argument("file")
    sp.add_argument("--name", help="the file's original name (shown to the user)")
    sp = add("analyze-music", cmd_analyze_music, "tempo, energy and a good start point of a song")
    sp.add_argument("file", nargs="?")
    sp.add_argument("--track")
    sp.add_argument("--root")
    sp.add_argument("--no-beats", action="store_true")
    sp.add_argument("--curve", action="store_true", help="include the 5 s loudness curve")
    sp.add_argument("--library", action="store_true", help="every song in Library/Music (features only)")
    sp = add("song-info", cmd_song_info, "waveform and suggested start of a local library song")
    sp.add_argument("--file", required=True, help="absolute path in Library/Music")
    return p


def main(argv=None) -> int:
    proto.capture_stdout()
    try:
        parser = build_parser()
        args = parser.parse_args(argv)
        if not getattr(args, "fn", None):
            raise EngineError("BAD_ARGS", "no command given",
                              "Reel Editor didn't tell the engine what to do. Please try again.")
        for key in ("project", "root", "file", "track", "music"):
            value = getattr(args, key, None)
            if value:
                safepath.local_path(value)
        for value in getattr(args, "files", []):
            safepath.local_path(value)
        result = args.fn(args)
        proto.done(result)
        return 0
    except EngineError as exc:
        proto.log(f"error {exc.code}: {exc.message}")
        proto.error(exc.code, exc.message, exc.user_message)
        return 1
    except KeyboardInterrupt:
        proto.error("CANCELLED", "interrupted", "Stopped.")
        return 1
    except MemoryError as exc:
        proto.error("OUT_OF_MEMORY", repr(exc),
                    "Your computer ran out of memory working on this video. Close other apps "
                    "and try again.")
        return 1
    except Exception as exc:   # noqa: BLE001 -- never die without telling the app why
        tb = traceback.format_exc()
        proto.log(tb)
        proto.error("INTERNAL", f"{type(exc).__name__}: {exc}\n{tb[-1500:]}",
                    "Something unexpected went wrong. Please try again; if it keeps happening, "
                    "restart Reel Editor.")
        return 1


if __name__ == "__main__":
    sys.exit(main())
