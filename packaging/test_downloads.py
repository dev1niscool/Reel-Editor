"""Offline tests for retry policy, integrity checks and cache publication."""
import contextlib
import hashlib
import http.client
import io
import shutil
import socket
import ssl
import subprocess
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import call, patch

import fetch_runtime

URL = "https://example.invalid/pinned.zip"
SPEC = {"file": "pinned.zip", "url": URL, "sha256": hashlib.sha256(b"trusted").hexdigest()}


def response(data=b"trusted", size=None):
    result = io.BytesIO(data)
    result.headers = {"Content-Length": str(size if size is not None else len(data))}
    return result


def status(code, after=None):
    return urllib.error.HTTPError(URL, code, "test", {"Retry-After": after} if after else {}, None)


class Downloads(unittest.TestCase):
    def setUp(self):
        self.cache = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(fetch_runtime, "CACHE", self.cache))
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.sleep = self.enterContext(patch("time.sleep"))

    def test_partial_body_and_temporary_dns_restart_in_a_clean_file(self):
        answers = [response(b"partial", 16), urllib.error.URLError(socket.gaierror(socket.EAI_AGAIN, "temporary")),
                   response()]
        with patch.object(fetch_runtime, "open_https", side_effect=answers) as get:
            destination = fetch_runtime.download(SPEC)
            self.assertEqual(destination.read_bytes(), b"trusted")
            self.assertEqual(list(self.cache.iterdir()), [destination])
            self.assertEqual(fetch_runtime.download(SPEC), destination)
            self.assertEqual(get.call_args_list, [call(URL)] * 3)
        self.assertEqual(self.sleep.call_args_list, [call(2), call(4)])

    def test_rate_limit_and_service_unavailable(self):
        with patch.object(fetch_runtime, "open_https", side_effect=[status(429, "12"), status(503), response()]):
            self.assertEqual(fetch_runtime.download(SPEC).read_bytes(), b"trusted")
        self.assertEqual(self.sleep.call_args_list, [call(12), call(4)])

    def test_attempt_limit_cleans_partial_files(self):
        with patch.object(fetch_runtime, "open_https", side_effect=[urllib.error.URLError(TimeoutError()),
                                                                  ConnectionResetError(), http.client.IncompleteRead(b"")]) as get:
            with self.assertRaises(http.client.IncompleteRead):
                fetch_runtime.download(SPEC)
            self.assertEqual(get.call_count, 3)
            self.assertEqual(self.sleep.call_count, 2)
        self.assertEqual(list(self.cache.iterdir()), [])

    def test_auth_tls_permanent_dns_disk_and_long_waits_are_terminal(self):
        failures = (status(401), status(403), status(404), status(501), status(429, "120"),
                    status(503, "Tue, 15 Dec 2026 16:00:00 GMT"), PermissionError(),
                    urllib.error.URLError(ssl.SSLCertVerificationError()),
                    urllib.error.URLError(socket.gaierror(socket.EAI_NONAME, "unknown")))
        for failure in failures:
            with self.subTest(error=failure), patch.object(fetch_runtime, "open_https", side_effect=failure) as get:
                with self.assertRaises(type(failure)):
                    fetch_runtime.download(SPEC)
                get.assert_called_once_with(URL)
                self.sleep.assert_not_called()
                self.assertEqual(list(self.cache.iterdir()), [])

    def test_retry_cannot_bypass_hash_or_publish_changed_bytes(self):
        with patch.object(fetch_runtime, "open_https", side_effect=[status(502), response(b"changed"), response()]) as get:
            with self.assertRaisesRegex(SystemExit, "CHECKSUM MISMATCH"):
                fetch_runtime.download(SPEC)
            self.assertEqual(get.call_count, 2)
            self.sleep.assert_called_once_with(2)
        self.assertEqual(list(self.cache.iterdir()), [])

    def test_no_plaintext_or_redirect_downgrade(self):
        with self.assertRaisesRegex(ValueError, "non-HTTPS"):
            fetch_runtime.download({**SPEC, "url": "http://example.invalid/pinned.zip"})
        with self.assertRaisesRegex(ValueError, "non-HTTPS"):
            fetch_runtime.HTTPSRedirect().redirect_request(None, None, 302, "", {}, "http://example.invalid/changed")
        self.sleep.assert_not_called()
        self.assertEqual(list(self.cache.iterdir()), [])

    @unittest.skipUnless(shutil.which("node"), "requires Node.js")
    def test_electron_download(self):
        # Uses Node's built-in test runner. This check runs before npm ci.
        test = Path(__file__).with_name("test-install-electron.cjs")
        result = subprocess.run(["node", "--test", test], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
