"""Offline packaging regressions. Run python -m unittest discover -s packaging."""
import contextlib
import hashlib
import io
import json
import os
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import desktop
import fetch_runtime
import hash_requirements
import mirror_gpl_sources


class PackagingTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)

    def test_wheel_platforms(self):
        for tag in ("cp311-cp311-win_amd64", "cp38-abi3-macosx_15_0_arm64",
                    "cp310-abi3-manylinux_2_28_x86_64", "py2.py3-none-any"):
            self.assertTrue(hash_requirements.wheel_ok(f"example-1.0-{tag}.whl"), tag)
        for tag in ("cp311-cp311-win_arm64", "cp312-abi3-macosx_15_0_arm64",
                    "cp311-cp311-musllinux_1_2_x86_64"):
            self.assertFalse(hash_requirements.wheel_ok(f"example-1.0-{tag}.whl"), tag)

    def test_lock_matches_engine_and_excludes_pyav(self):
        fetch_runtime.check_licenses()
        self.assertTrue(hash_requirements.check())
        packages = {name for name, _, _ in hash_requirements.runtime_pins()}
        self.assertIn("pi-heif", packages)
        self.assertIn("faster-whisper", packages)
        self.assertTrue(packages.issuperset({"yt-dlp", "yt-dlp-ejs"}))
        self.assertTrue(packages.isdisjoint({"av", "pillow-heif"}))

    def test_lock_rejects_extra_pins_with_correct_header(self):
        altered = self.work / "lock.txt"
        altered.write_bytes(hash_requirements.OUT.read_bytes() + b"extra==1 --hash=sha256:" + b"a" * 64 + b"\n")
        with patch.object(hash_requirements, "OUT", altered), contextlib.redirect_stderr(io.StringIO()):
            self.assertFalse(hash_requirements.check())

    def test_media_tools_match_the_two_reviewed_wheels(self):
        pins = fetch_runtime.media_requirements().splitlines()
        self.assertEqual(len(pins), 2)
        self.assertEqual(set(fetch_runtime.MEDIA_TOOLS["deno"]["platforms"]), set(fetch_runtime.PLATFORMS))
        altered = self.work / "lock.txt"
        altered.write_text("yt-dlp==1.0 --hash=sha256:" + "a" * 64, encoding="utf-8")
        with patch.object(fetch_runtime, "REQUIREMENTS_HASHED", altered):
            with self.assertRaisesRegex(SystemExit, "locked PyPI wheel"):
                fetch_runtime.media_requirements()

    def test_deno_rejects_changed_executable_or_extra_payload(self):
        archive = self.work / "deno.zip"
        for extra in (True, False):
            with zipfile.ZipFile(archive, "w") as z:
                z.writestr("deno", b"not the pinned executable")
                if extra:
                    z.writestr("more", b"unwanted file")
            with patch.object(fetch_runtime, "download", return_value=archive), patch("subprocess.check_output") as run:
                with self.assertRaisesRegex(SystemExit, "Unexpected files" if extra else "checksum mismatch"):
                    fetch_runtime.install_deno("linux-x64", self.work)
                run.assert_not_called()
            self.assertFalse((self.work / "deno/deno").exists())

    def test_corrupt_downloads_cannot_be_installed(self):
        spec = {"file": "test.zip", "url": "https://example.invalid/test.zip",
                "sha256": hashlib.sha256(b"trusted").hexdigest()}
        response = io.BytesIO(b"corrupt")
        response.headers = {}
        cache = self.work / spec["file"]
        cache.write_bytes(b"corrupt cache")
        with patch.object(fetch_runtime, "CACHE", self.work), patch.object(fetch_runtime, "open_https", return_value=response):
            with contextlib.redirect_stdout(io.StringIO()), self.assertRaisesRegex(SystemExit, "CHECKSUM MISMATCH"):
                fetch_runtime.download(spec)
        self.assertFalse(cache.exists())

    def test_stale_native_recipe_stops_before_execution(self):
        filename = f"ffmpeg-{fetch_runtime.FFMPEG_VERSION}-re1-linux-x64.zip"
        with zipfile.ZipFile(self.work / filename, "w") as z:
            z.writestr("BUILD.json", json.dumps({"recipe": {}}))
        with patch.object(fetch_runtime, "FFMPEG_LOCAL", self.work), patch("subprocess.check_output") as run:
            with self.assertRaisesRegex(SystemExit, "Stale FFmpeg"):
                fetch_runtime.install_ffmpeg("linux-x64", self.work / "runtime")
            run.assert_not_called()

    def test_source_zip_rejects_modified_or_missing_sources(self):
        recipe = {"build.sh": b"recipe"}
        sources = {"source.tar": ("https://example.invalid", hashlib.sha256(b"trusted").hexdigest())}
        archive = self.work / "test-sources.zip"
        with patch.object(mirror_gpl_sources, "inputs", return_value=(recipe, sources)):
            for data in (None, b"changed", b"trusted"):
                with zipfile.ZipFile(archive, "w") as z:
                    z.writestr("build.sh", b"recipe")
                    if data:
                        z.writestr("source.tar", data)
                if data == b"trusted":
                    mirror_gpl_sources.verify(archive)
                else:
                    with self.assertRaises(SystemExit):
                        mirror_gpl_sources.verify(archive)

    def test_source_archive_ignores_checkout_modes_line_endings_and_mtimes(self):
        repo = self.work / "source"
        here = repo / "packaging"
        recipe = here / "ffmpeg"
        archive = self.work / "release.zip"
        cache = here / "cache"
        payload = cache / "ffmpeg/src/library.tar"
        payload.parent.mkdir(parents=True)
        payload.write_bytes(b"binary\r\ninput\x00")
        digest = fetch_runtime.sha256_of(payload)
        manifest = f"library\tlibrary.tar\t{digest}\thttps://example.invalid\tMIT\tlib\n"
        files, _ = mirror_gpl_sources.inputs()
        files.pop("SHA256SUMS.txt")
        files["packaging/ffmpeg/sources.txt"] = manifest.encode()
        with patch.multiple(mirror_gpl_sources, REPO=repo, HERE=here, RECIPE=recipe, CACHE=cache, OUT=archive, EXTRA={}):
            builds = []
            for newline, mode, mtime in ((b"\r\n", 0o600, 1700000000), (b"\n", 0o755, 1750000000)):
                for name, data in files.items():
                    local = repo / name
                    local.parent.mkdir(parents=True, exist_ok=True)
                    local.write_bytes(data.replace(b"\n", newline))
                    local.chmod(mode)
                    os.utime(local, (mtime, mtime))
                mirror_gpl_sources.build()
                builds.append(archive.read_bytes())
            self.assertEqual(builds[0], builds[1])
            with zipfile.ZipFile(archive) as z:
                self.assertEqual(z.read("packaging/ffmpeg/src/library.tar"), payload.read_bytes())
                for item in z.infolist():
                    self.assertEqual(item.date_time, (1980, 1, 1, 0, 0, 0))
                    self.assertEqual(item.create_system, 3)
                    self.assertEqual(item.external_attr >> 16, 0o100755 if item.filename.endswith(".sh") else 0o100644)

    def test_wrong_release_tag_fails_before_build(self):
        with patch.dict(os.environ, GITHUB_REF_TYPE="tag", GITHUB_REF_NAME="v999.0.0"), patch.object(desktop, "run") as run:
            with self.assertRaisesRegex(SystemExit, "Expected the tag"):
                desktop.prepare()
            run.assert_not_called()

    @unittest.skipUnless(os.name == "posix", "requires POSIX file modes")
    def test_linux_archive_has_executable_programs_and_relative_symlinks(self):
        source, target = self.work / "app", self.work / "app.tar.gz"
        for name in ("reel-editor", "resources/deno/deno", "resources/ffmpeg/ffmpeg", "resources/ffmpeg/ffprobe",
                     "resources/python/bin/python3.11"):
            f = source / name
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b"program")
            f.chmod(0o700)
        (source / "resources/python/bin/python3").symlink_to("python3.11")
        desktop.archive_linux(source, target)
        with tarfile.open(target) as tar:
            self.assertEqual(tar.getmember("reel-editor/reel-editor").mode, 0o755)
            self.assertEqual(tar.getmember("reel-editor/resources/python/bin/python3").linkname, "python3.11")
            self.assertEqual(tar.getmember("reel-editor/resources/ffmpeg/ffmpeg").mode, 0o755)
            self.assertEqual(tar.getmember("reel-editor/resources/deno/deno").mode, 0o755)
            self.assertTrue(all(m.uid == 0 and m.mtime == 0 for m in tar))


if __name__ == "__main__":
    unittest.main()
