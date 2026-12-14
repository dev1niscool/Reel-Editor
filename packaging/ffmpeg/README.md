# Rebuild FFmpeg and FFprobe

Reel Editor runs these programs in separate processes. The build uses FFmpeg 7.1.6 with x264, libass, FreeType, HarfBuzz, FriBidi, zimg and zlib. Its license is GPL version 3. Networking and automatic library detection are disabled. Apple builds include VideoToolbox and AudioToolbox. Windows builds include NVIDIA and AMD headers and the oneVPL dispatcher for Intel. The GPU drivers stay on the user's machine.

## Source archive

Extract the matching `Reel-Editor-<version>-sources.zip` from the installer download. It contains this recipe, the archives listed in `packaging/ffmpeg/sources.txt`, additional sources for the Python wheels and `SHA256SUMS.txt`. Run the commands below from the extracted top-level directory. The same commands work from a regular repository checkout.

`build.sh` reads `packaging/ffmpeg/src/` in the source ZIP first. In a repository checkout it fetches missing tarballs over HTTPS from the URLs in `sources.txt`. For FreeType, the build uses the MacPorts mirror and retries via Buildroot if the download fails. The original GNU Savannah archive and both mirrors have the same pinned SHA-256. All paths verify SHA-256 before extraction. Use a new work directory after changing the recipe or a library. Keep spaces out of the work directory path because several upstream configure scripts split compiler flags on spaces.

## Build on the target platform

On **Windows x64**, install [MSYS2](https://www.msys2.org/) and run the following in a UCRT64 shell.

```sh
pacman -S --needed base-devel autoconf automake libtool make diffutils perl curl \
  mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-nasm \
  mingw-w64-ucrt-x86_64-meson mingw-w64-ucrt-x86_64-ninja \
  mingw-w64-ucrt-x86_64-pkgconf mingw-w64-ucrt-x86_64-cmake \
  mingw-w64-ucrt-x86_64-python
bash packaging/ffmpeg/build.sh "$PWD/packaging/cache/ffmpeg"
```

On **macOS 15 or later** with Apple silicon, use Xcode command line tools and Python 3.12 or 3.13. On **Linux x86-64**, use a glibc system with GCC, G++, make, NASM, Perl, curl, xz and Python 3.12 or 3.13 with venv. Run the following in Bash.

```sh
bash packaging/ffmpeg/build.sh "$PWD/packaging/cache/ffmpeg"
```

The macOS and Linux builds compile their own autotools and pkgconf. They install the two build-only Python wheels listed with hashes in `build-tools-requirements.txt` from PyPI. Windows uses the MSYS2 build tools. Use `JOBS=2` before the command to limit compiler concurrency.

The output is `release/ffmpeg/ffmpeg-7.1.6-re1-<platform>.zip`. It contains both executables, the compiler and FFmpeg configuration in `BUILDINFO.txt`, and local SHA-256 values in `BUILD.json`. Compiler, operating system and timestamp differences can change binary hashes between builds.

## Review or update the recipe

The upstream release signing key fingerprint for FFmpeg is `FCF9 86EA 15E6 E293 A564 4F10 B432 2F04 D676 58D8`. The source companion includes the FFmpeg release signatures in `sources/`. Verify new versions against the upstream key, update the pins and notices, and rebuild with a clean work directory. Check the installed caption, audio and video tests before distribution.

The recipe applies one compatibility edit to libvpl for MinGW. Its `sed` command limits a pre-VS2005 compatibility shim to MSVC builds. FFmpeg and x264 use the original upstream sources.
