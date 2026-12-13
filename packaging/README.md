# Build Reel Editor desktop

## Download and verify

Each desktop artifact contains one installer or archive, a matching `-sources.zip` companion and `SHA256SUMS.txt`. The companion includes the FFmpeg and FFprobe source and build scripts. Keep it next to every distributed installer. See [third-party licenses](../THIRD_PARTY.md).

| Target | File for 0.3.0 | Installation |
|---|---|---|
| Windows x64 | `Reel-Editor-Setup-0.3.0-x64.exe` | Per-user NSIS installer. The app offers verified Microsoft setup if the media engine needs it. |
| Apple silicon, macOS 15+ | `Reel-Editor-0.3.0-arm64.dmg` | Mount and drag Reel Editor to Applications. |
| Linux x86-64 | `Reel-Editor-0.3.0-linux-x64.tar.gz` | Extract and run `reel-editor/reel-editor` from a graphical session. Use a system with glibc compatible with Ubuntu 24.04, GTK 3, NSS, ALSA and support for Chromium's sandbox. |

On Windows, no separate setup is needed if the media engine loads successfully. At the first edit or model download, Reel Editor checks the installed Python modules locally. If the Microsoft Visual C++ v14 x64 runtime is missing or incompatible, the app asks before downloading Microsoft's installer. It shows the direct source, a temporary location under its app data directory and the Windows system directory. The visible Microsoft installer asks you to accept its terms and may require administrator approval. You can cancel.

The [runtime helper](../app/src/main/windows-runtime.ts) uses the version-specific Microsoft URL, byte count and SHA-256 for [14.52.37029.0](https://github.com/microsoft/winget-pkgs/blob/master/manifests/m/Microsoft/VCRedist/2015%2B/x64/14.52.37029.0/Microsoft.VCRedist.2015%2B.x64.installer.yaml). Windows PowerShell checks the on-disk hash and Microsoft Corporation Authenticode signature under a read lock. The installer is stored temporarily under the user data directory at `vc-runtime-<random>/VC_redist.x64.exe` and removed after setup or cancellation. Microsoft installs `MSVCP140.dll` and `MSVCP140_1.dll` in the system directory, typically `C:\Windows\System32`. The helper checks both [registry views](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files#install-the-redistributable-packages) on import failure and never installs over an equal or newer runtime. If an existing runtime needs repair, open Windows Settings, select Apps, find Microsoft Visual C++ Redistributable (x64), then choose Modify and Repair. [Microsoft's installation guide](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist) also covers manual setup.

The default Windows installer is unsigned. On macOS, an ad hoc seal checks bundle integrity. It does not establish a verified publisher, and the app has no Apple notarization. The OS may warn or block first launch. Verify the source of the release and compare the checksum before installing. A checksum detects file corruption but cannot authenticate the publisher.

From the download directory on Linux use `sha256sum --check SHA256SUMS.txt`. On macOS use `shasum -a 256 --check SHA256SUMS.txt`. These commands check every listed file. When downloading only your platform's installer from a multi-platform release, hash that file alone and compare its line. On Windows, `Get-FileHash .\Reel-Editor-Setup-0.3.0-x64.exe -Algorithm SHA256` prints the expected type of hash.

## Native builds

Use a clean checkout, Node 24, Python 3.12 or 3.13 and the [native build tools](ffmpeg/README.md). The builder consumes the repository lockfile with `npm ci --ignore-scripts`, then runs Electron's own pinned installer explicitly. The app embeds a separate CPython 3.11.18 runtime, so end users need neither Node nor Python. The source build takes longer than an app-only development build and needs several gigabytes of temporary disk space.

Run the command for your machine from the repository root.

```powershell
# Windows, after installing the UCRT64 packages in ffmpeg/README.md
.\packaging\build-win.ps1
```

```sh
# macOS on Apple silicon
bash packaging/build-mac.sh
# Linux x86-64
bash packaging/build-linux.sh
```

The macOS or Linux checkout path should contain no spaces. On Windows, pass `-MsysRoot` if MSYS2 is installed outside `C:\msys64`. Each wrapper reinstalls the locked workspace dependencies. Outputs go to `release/artifacts/<platform>/`. The unpacked Electron build is under `app/release/`. A new version or changed build recipe needs a clean output and compiler workspace.

## Build and release workflow

[Desktop installers](../.github/workflows/desktop.yml) has two triggers.

* A manual GitHub Actions run builds, installs and tests all three platforms. The resulting artifacts are retained for 14 days. A manual run never publishes.
* A push of a version tag such as `v0.3.0` also creates a GitHub release, only after all three builds and installer tests pass. The tag must match the app, AI and root package versions. A separate job with repository contents write permission checks each SHA-256 manifest, compares all source archives and uploads exactly the installers, the source companion and a combined manifest. It runs no checkout or build commands.

The build jobs have read access to repository contents. They use pinned action revisions and hosted compiler toolchains. The release job uses the built-in GitHub token. The workflow needs no publisher credentials. Do not distribute an installer if the corresponding source is missing. Retain the source as long as the binary is available.

The installation checks open the app with Playwright and a temporary profile. They verify the real engine and `@reeleditor/ai`, import the sample project, decode its original and edited previews and render an H.264/AAC clip with visible captions. They also check the speech decoder, VAD and face model without downloading a speech model. The Windows test uses the real NSIS installer and uninstaller on disposable runners. The other tests mount or extract the actual download into temporary folders. For local checks on a Mac or Linux machine with a running display, use the matching script.

```sh
bash packaging/test-mac-install.sh release/artifacts/mac-arm64/*.dmg
bash packaging/test-linux-install.sh release/artifacts/linux-x64/*.tar.gz
```

## How dependencies are checked

* `desktop.py prepare` validates notices, dependencies and versions, installs Electron using the hashes in the locked npm package, and builds the app and AI code. The native [FFmpeg build](ffmpeg/README.md) then compiles SHA-256 pinned sources.
* `desktop.py package` collects corresponding source, builds the runtime, invokes the local electron-builder with publishing disabled, and stages the finished files. `make-config.js` resolves the builder template. `after-pack.js` compiles Python bytecode before signing.
* `fetch_runtime.py` verifies python-build-standalone, wheels, FFmpeg build inputs, notices and YuNet. Regenerate the wheel lock with `python packaging/hash_requirements.py` after changing `engine/requirements.txt` or `packaging/requirements-extra.txt`. It covers the three CPython 3.11 targets. In the installer, a reviewed adaptation of MIT Faster Whisper uses `whisper_audio.py` and the external FFmpeg executable to avoid embedding PyAV's GPL codecs. The wheel's upstream file digest is checked before the change and `pip check` runs afterward.
* `python packaging/gen_npm_notices.py` rebuilds the shipped npm notices from the installed dependency tree. Its `--check` mode verifies the committed file. `python packaging/mirror_gpl_sources.py --check` verifies the corresponding-source archive offline.
* The installed `resources` directory contains `app.asar`, `python`, `engine`, `ffmpeg`, `deno`, `fonts`, `templates`, `sample`, `demo-edit` and `licenses`. The runtime manifest records installed wheel versions and SHA-256 values for the Python archive, wheel lock, Deno and native FFmpeg build.

## Music import tools

The installer includes the universal Python wheels for yt-dlp and yt-dlp-ejs, without extras. Deno comes from the official denoland/deno release. [media-tools.json](media-tools.json) lists the source releases, versions and SHA-256 pins for the wheels, archives and extracted executables. The same file is installed under `licenses/`. The builder copies only the Deno executable to `resources/deno/`. It makes no changes to the system PATH. Installer checks read versions and verify local files without contacting YouTube.

For a development checkout, use `node tools/setup.mjs --with-music` as described in the [development guide](../docs/development.md). To add music tools manually to an existing environment, activate the engine's Python virtual environment and run these commands at the repository root.

```sh
python packaging/fetch_runtime.py --media-tools-only
python -m pip install --no-index --find-links=packaging/cache --only-binary=:all: --require-hashes --no-deps -r packaging/cache/media-tools.hashed.txt
```

The first command verifies the official downloads and prepares `packaging/cache/deno/deno` or `deno.exe`. The second installs just the two verified wheels from that local cache. When upgrading, cross-check the Deno ZIP hashes with the release's SHA-256 files, review the license notices, update both `media-tools.json` and `requirements-extra.txt`, then regenerate the installer wheel lock.

## Optional signing outside CI

For a Windows organization that already has Azure Artifact Signing configured, `build-win.ps1 -Sign` uses the TrustedSigning PowerShell module and .NET SDK. Set `RS_AZURE_ENDPOINT`, `RS_AZURE_ACCOUNT`, `RS_AZURE_PROFILE`, `RS_AZURE_PUBLISHER`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET` in the local signing environment. Keep these values out of version control. The signing scripts check all PE signatures and the installer publisher.

For a Mac with a Developer ID Application certificate and a saved notarytool profile, `bash packaging/sign-mac.sh --profile <profile>` signs the unpacked build and submits it to Apple for notarization. Run `python3 packaging/desktop.py collect` afterward to stage the new disk image and regenerate its checksum. Verify it with the macOS installation test above.
