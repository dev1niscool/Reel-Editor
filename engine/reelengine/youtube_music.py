"""Isolated browser-free YouTube music helper. Never imported by the engine CLI.

The desktop main process starts a fresh isolated interpreter in a private scratch
directory for each explicit request. Search and link lookups return metadata.
Only an import may fetch one direct, public, non-DRM audio stream.
"""
from __future__ import annotations

import io
import json
import math
import os
from pathlib import Path
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
AUDIO_LIMIT = 32 * 1024 * 1024
METADATA_LIMIT = 12 * 1024 * 1024
MAX_DURATION = 15 * 60
YOUTUBE = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtubei.googleapis.com"}
CDN = re.compile(r"(?:[a-z0-9-]+\.)+googlevideo\.com")
HEADERS = {
    "user-agent", "accept", "accept-language", "content-type", "origin", "referer",
    "x-youtube-client-name", "x-youtube-client-version", "x-goog-visitor-id",
}


class MusicError(Exception):
    """The only errors that may cross the subprocess boundary."""


def emit(**message):
    print(json.dumps(message, ensure_ascii=True, allow_nan=False), flush=True)


def allowed(url, *, audio=False):
    if not isinstance(url, str) or not url.isascii() or len(url) > 16384 or re.search(r"[\\\x00-\x20\x7f]", url):
        return False
    try:
        u = urllib.parse.urlsplit(url)
        # Raw authority comparison rejects ports, trailing dots, credentials and escapes.
        if u.scheme != "https" or u.netloc != u.hostname or u.fragment:
            return False
        if audio:
            return bool(CDN.fullmatch(u.netloc) and u.path == "/videoplayback")
        if u.netloc not in YOUTUBE:
            return False
        if u.path in {"/youtubei/v1/search", "/youtubei/v1/player", "/youtubei/v1/next"}:
            return True
        return u.netloc != "youtubei.googleapis.com" and (
            u.path in {"", "/", "/watch", "/tv", "/iframe_api", "/results"}
            or (".." not in u.path and bool(re.fullmatch(r"/s/player/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_./-]+\.js", u.path)))
        )
    except ValueError:
        return False


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise MusicError("RESTRICTED")


class Transport:
    """No configured proxy, cookie processor, ambient credentials or redirects."""

    def __init__(self):
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        self.remaining = 40 * 1024 * 1024
        self.requests = 0

    def open(self, url, headers, *, method="GET", data=None, audio=False):
        if not allowed(url, audio=audio) or method not in {"GET", "POST"}:
            raise MusicError("RESTRICTED")
        if data is not None and (not isinstance(data, bytes) or len(data) > 512 * 1024):
            raise MusicError("RESTRICTED")
        self.requests += 1
        if self.requests > 30:
            raise MusicError("UNAVAILABLE")
        clean = {k: v for k, v in headers.items() if k.lower() in HEADERS and isinstance(v, str)}
        clean["Accept-Encoding"] = "identity"
        req = urllib.request.Request(url, data=data, headers=clean, method=method)
        try:
            response = self.opener.open(req, timeout=10)
        except urllib.error.HTTPError as error:
            error.close()
            raise MusicError("RESTRICTED" if error.code in (401, 403, 429, 451) else "UNAVAILABLE") from None
        except (urllib.error.URLError, TimeoutError, OSError):
            raise MusicError("NETWORK") from None
        if response.status != 200 or response.url != url or response.headers.get("Content-Encoding", "identity") != "identity":
            response.close()
            raise MusicError("UNAVAILABLE")
        return response

    def metadata(self, request, adapter):
        # All yt-dlp network calls, including JS player metadata, come through
        # here. No CDN host is accepted during extraction, even for link lookup.
        with self.open(request.url, request.headers, method=request.method, data=request.data) as response:
            cap = min(METADATA_LIMIT, self.remaining)
            content = response.read(cap + 1)
            if len(content) > cap:
                raise MusicError("UNAVAILABLE")
            self.remaining -= len(content)
            headers = {k: v for k, v in response.headers.items() if k.lower() != "set-cookie"}
            return adapter(io.BytesIO(content), response.url, headers)

    def audio(self, fmt, headers):
        ext = fmt["ext"]
        expected_type = "audio/mp4" if ext == "m4a" else "audio/webm"
        with self.open(fmt["url"], headers, audio=True) as response:
            if response.headers.get_content_type() != expected_type:
                raise MusicError("UNAVAILABLE")
            length = int(response.headers.get("Content-Length", 0))
            expected = fmt.get("filesize") or 0
            if length > AUDIO_LIMIT or expected > AUDIO_LIMIT:
                raise MusicError("SIZE")
            if length and expected and length != expected:
                raise MusicError("INCOMPLETE")
            total = length or expected
            size, last = 0, 0
            with open("source." + ext, "xb") as target:
                while block := response.read(128 * 1024):
                    size += len(block)
                    if size > AUDIO_LIMIT:
                        raise MusicError("SIZE")
                    target.write(block)
                    if total:
                        pct = min(75, 15 + int(60 * size / total))
                        if pct > last:
                            emit(progress=pct)
                            last = pct
            if not size or (total and size != total):
                raise MusicError("INCOMPLETE")
            return {"ext": ext, "size": size}


def client(transport, importing):
    # The Python API does not read yt-dlp CLI configuration. Disable plugin
    # discovery before importing it and register just the two needed extractors.
    os.environ["YTDLP_NO_PLUGINS"] = "1"
    os.environ["DENO_NO_UPDATE_CHECK"] = "1"
    from yt_dlp import YoutubeDL
    from yt_dlp.extractor.youtube import YoutubeIE, YoutubeSearchIE
    from yt_dlp.globals import plugin_dirs
    from yt_dlp.networking.common import Response

    plugin_dirs.value = []

    class PublicYoutube(YoutubeDL):
        def urlopen(self, request):
            return transport.metadata(request, Response)

    deno = Path(os.environ.get("REEL_DENO", ""))
    runtime = {"deno": {"path": str(deno)}} if importing and deno.is_absolute() and deno.is_file() else {}
    opts = {
        "quiet": True, "no_warnings": True, "warn_when_outdated": False,
        "cachedir": False, "geo_bypass": False, "proxy": "", "usenetrc": False,
        "js_runtimes": runtime, "remote_components": [], "enable_file_urls": False,
        "cookiefile": None, "cookiesfrombrowser": None, "noplaylist": True,
        "simulate": True, "skip_download": True, "check_formats": False,
        "extractor_retries": 0, "retries": 0, "socket_timeout": 10,
        "allow_unplayable_formats": False, "ignore_no_formats_error": not importing,
        "extractor_args": {"youtube": {"skip": ["hls", "dash", "translated_subs"]}},
    }
    ydl = PublicYoutube(opts, auto_init=False)
    ydl.add_info_extractor(YoutubeSearchIE())
    ydl.add_info_extractor(YoutubeIE())
    return ydl


def valid_video(info):
    duration = info.get("duration")
    return bool(
        isinstance(info.get("id"), str) and VIDEO_ID.fullmatch(info["id"])
        and info.get("ie_key") in (None, "Youtube")
        and info.get("availability") in (None, "public")
        and not info.get("is_live") and not info.get("was_live")
        and info.get("live_status") in (None, "not_live")
        and not info.get("has_drm") and not info.get("age_limit")
        and isinstance(duration, (int, float)) and 0 < duration <= MAX_DURATION
    )


def summary(info):
    def label(key):
        value = info.get(key)
        return value[:300] if isinstance(value, str) else ""

    return {
        "videoId": info["id"], "duration": info["duration"], "title": label("title"),
        "channel": label("channel") or label("uploader"), "artist": label("artist"),
        "verified": info.get("channel_is_verified") is True,
    }


def choose_format(formats):
    candidates = []
    for fmt in formats:
        if (fmt.get("has_drm") or fmt.get("vcodec") != "none" or fmt.get("fragments")
                or fmt.get("manifest_url") or fmt.get("protocol") not in (None, "https")
                or not allowed(fmt.get("url"), audio=True)):
            continue
        ext = fmt.get("ext")
        codec = fmt.get("acodec", "")
        if not ((ext == "m4a" and codec in ("mp4a.40.2", "aac")) or (ext == "webm" and codec == "opus")):
            continue
        size = fmt.get("filesize") or fmt.get("filesize_approx") or 0
        rate = fmt.get("abr") or fmt.get("tbr") or 0
        if not (0 <= size <= AUDIO_LIMIT and 0 <= rate <= 384):
            continue
        candidates.append(fmt)
    if not candidates:
        raise MusicError("NO_AUDIO")
    return max(candidates, key=lambda f: (f.get("abr") or f.get("tbr") or 0, f["ext"] == "m4a"))


def run(task):
    op = task.get("op")
    query = task.get("query")
    video_id = task.get("videoId")
    if op == "search":
        if not isinstance(query, str) or not 1 <= len(query) <= 160 or not query.isprintable():
            raise MusicError("INVALID")
    elif op not in {"lookup", "import"} or not isinstance(video_id, str) or not VIDEO_ID.fullmatch(video_id):
        raise MusicError("INVALID")

    transport = Transport()
    with client(transport, op == "import") as ydl:
        if op == "search":
            items = []
            searches = [query]
            if "official audio" not in query.lower():
                searches.append(query + " official audio")
            for term in searches:
                try:
                    page = ydl.extract_info("ytsearch12:" + term, ie_key="YoutubeSearch",
                                            process=False, download=False)
                    for record in page["entries"]:
                        if valid_video(record):
                            items.append(summary(record))
                except Exception:
                    if not items:
                        raise
                    break
            return {"items": items}

        url = "https://www.youtube.com/watch?v=" + video_id
        info = ydl.extract_info(url, ie_key="Youtube", process=False, download=False)
        if not valid_video(info) or info["id"] != video_id:
            raise MusicError("RESTRICTED")
        if op == "lookup":
            return {"items": [summary(info)]}
        expected = task.get("duration")
        if not isinstance(expected, (int, float)) or not math.isfinite(expected) or abs(info["duration"] - expected) > 3:
            raise MusicError("CHANGED")
        if info.get("availability") != "public":
            raise MusicError("RESTRICTED")
        fmt = choose_format(info.get("formats") or [])
        # Respect any public start time supplied by the extractor.
        delay = (fmt.get("available_at") or 0) - time.time()
        if delay > 30:
            raise MusicError("UNAVAILABLE")
        if delay > 0:
            time.sleep(delay)
        headers = {**ydl.params["http_headers"], **(fmt.get("http_headers") or {})}
        return {"videoId": video_id, "duration": info["duration"], **transport.audio(fmt, headers)}


if __name__ == "__main__":
    try:
        emit(result=run(json.loads(sys.stdin.buffer.read(4096))))
    except MusicError as error:
        emit(error=str(error))
    except ImportError:
        emit(error="MISSING")
    except Exception:
        # URLs, queries, signed parameters and local paths never enter logs or IPC.
        emit(error="UNAVAILABLE")
