# Run Reel Editor from source

This guide builds the desktop app in a local checkout. To use a packaged app or create an installer, see the [desktop packaging guide](../packaging/README.md).

## Prerequisites

Use a native 64-bit terminal and an ordinary user account. Install [Node.js 24 LTS with npm](https://nodejs.org/en/download), [CPython 3.11](https://www.python.org/downloads/) with `venv` and `ensurepip` **or** [uv](https://docs.astral.sh/uv/getting-started/installation/), and [FFmpeg with ffprobe](https://ffmpeg.org/download.html) 6.1 or newer. A recent uv that knows CPython 3.11.18 can obtain the interpreter automatically. No global npm or pip package installs are required.

Use an FFmpeg build with libx264, AAC, libass subtitles and loudnorm. Include zscale and tonemap for HDR footage, and libmp3lame and lavfi for the end-to-end fixtures. Put both executables on PATH. For the app and setup only, `REELENGINE_FFMPEG` and `REELENGINE_FFPROBE` can point to absolute paths.

| Host | Native prerequisites |
| --- | --- |
| Linux x86-64 | Ubuntu 24.04 or compatible glibc, GTK 3, NSS, ALSA and a desktop session with Chromium sandbox support. On Ubuntu, `sudo apt install ffmpeg libgtk-3-0t64 libnss3 libasound2t64 libgbm1 xvfb xauth` supplies the media and display packages. |
| macOS 15+ on Apple silicon | Use arm64 builds of Node and Python. An x64 shell under Rosetta selects incompatible packages. If your FFmpeg lacks subtitles, select a full build with libass. |
| Windows x64 | Use native PowerShell and the [Microsoft Visual C++ v14 x64 runtime](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist). Reopen the terminal after changing PATH. Use `npm.cmd` if PowerShell restricts `npm.ps1`. |

## First launch

Run from the repository root. The plan only reads the local manifests. Setup needs network access. Close any running dev server before setup replaces workspace dependencies.

```sh
node tools/setup.mjs --plan
node tools/setup.mjs
node tools/setup.mjs --check
npm run dev
```

The default setup supports local music, cutting, captions and rendering. Start with the sample edit to work offline without downloading a speech model. For a new recording, use the app's explicit model download. No API key or account is required for local editing.

For the optional YouTube music search and import tools, use the following setup and check commands instead. This prepares the tools without searching for or downloading media.

```sh
node tools/setup.mjs --with-music
node tools/setup.mjs --check --with-music
```

`npm run setup -- --with-music` calls the same entry point. `node tools/setup.mjs --help` lists all options. To choose a specific interpreter for a new environment, add `--python "/path/to/python3.11"`. Setup reuses an existing private CPython 3.11 environment. Running base setup again leaves previously installed music tools in place.

## Downloads and local files

| Source | Verification and destination |
| --- | --- |
| Installed Python 3.11 or uv | Setup tries local interpreters first. If needed, uv downloads CPython 3.11.18 from the Astral python-build-standalone releases on GitHub using uv's version and checksum data. It stays in `packaging/cache/dev-python`, off PATH. Keep this directory while the virtual environment uses it. |
| [PyPI](https://pypi.org/) and files.pythonhosted.org | pip installs binary wheels in `engine/.venv` with `--require-hashes --no-deps`. The [packaging lock](../packaging/requirements-runtime.hashed.txt) supplies the runtime and HEIC decoder. The [source lock](../tools/requirements-dev.hashed.txt) adds PyAV and pytest. A plain relative path in `reeleditor_source.pth` lets this environment import `engine/` from any working directory. |
| [npm registry](https://registry.npmjs.org/) | `npm ci --ignore-scripts` replaces workspace `node_modules` using [package-lock.json](../package-lock.json) and its SHA-512 integrity entries. Dependency lifecycle scripts stay disabled. |
| [Electron releases](https://github.com/electron/electron/releases) | The pinned npm module's installer checks the native Electron archive against its included SHA-256 checksum and extracts it to `node_modules/electron/dist`. |
| Optional [music tools](../packaging/media-tools.json) | `packaging/fetch_runtime.py --media-tools-only` checks the GitHub Deno archive, extracted executable and both PyPI wheels against SHA-256 pins. Files stay under `packaging/cache`. pip installs the cached yt-dlp and yt-dlp-ejs wheels into the virtual environment with the package index disabled. |

npm, pip, Electron and uv can also populate their normal user caches. Setup builds `ai/dist` and `app/out` and leaves projects, settings, API keys and speech models alone. The offline `--check` verifies local versions, importability, media support and build outputs. It also hashes the Deno executable with `--with-music`. It does not reinstall packages or authenticate every file in an existing dependency tree. Use a fresh checkout for a clean install.

Behind a proxy, use Node 24.22.3 as in CI or a newer Node 24 release. The [Electron installer wrapper](../packaging/install-electron.cjs) uses Node's built-in proxy support for `HTTPS_PROXY` or `https_proxy`, including `NO_PROXY` exclusions. An explicit `NODE_USE_ENV_PROXY=0` opts out. The installer retries temporary network errors up to twice and stops on a failed checksum.

## Tests

The setup tests use Node's built-in test runner and can run before the first install. A typical Linux check after installing the prerequisites is below.

```sh
npm run test:setup
node tools/setup.mjs --with-music
node tools/setup.mjs --check --with-music
npm run typecheck
npm test
engine/.venv/bin/python -m pytest engine/tests -q
xvfb-run -a npm run e2e
```

In a graphical session on Linux or macOS, run `npm run e2e` directly. On Windows use `engine\.venv\Scripts\python.exe -m pytest engine/tests -q` and `npm.cmd run e2e`. Playwright launches the installed Electron app. A separate browser download is unnecessary. Some engine tests need optional local fixtures or speech weights and report a skip when absent.

For an isolated manual launch, set `REELEDITOR_ROOT` and `REELEDITOR_USER_DATA` to two disposable absolute directories before `npm run dev`. The first redirects projects and the library. The second redirects the app profile. Unset `REELEDITOR_MODELS_DIR`, `REELEDITOR_ENGINE_DIR` and `REELEDITOR_PYTHON` to use this profile's models and the checked-out engine.

## Maintenance

- After a dependency change, rerun setup. For everyday changes use `npm run dev`. Run `npm run build` to regenerate both workspaces and `npm start` to open the built app.
- For an incompatible or moved Python environment, close the app, move `engine/.venv` aside and rerun setup. Keep other project data intact. If an installer fails integrity checks, verify the checkout and source. Never bypass checksum validation.
- After changing an engine or packaging pin, follow the [lock regeneration steps](../packaging/README.md#how-dependencies-are-checked). For a PyAV or pytest change, update `tools/requirements-dev.hashed.txt` with the reviewed SHA-256 values for non-yanked supported wheels from PyPI. `packaging/hash_requirements.py` provides `fetch_hashes(name, version)` for that selection. Match PyAV to `engine/requirements.txt`. Verify a clean setup on each native target.
- The [engine guide](../engine/README.md) covers CLI inputs and outputs. From the `engine` directory use `.venv/bin/python -m reelengine doctor` or `.venv\Scripts\python.exe -m reelengine doctor`. A missing speech model on a new setup is expected.
