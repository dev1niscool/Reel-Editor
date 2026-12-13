# Reel Editor music

These three original instrumentals were composed and synthesized for Reel Editor. You can use, trim and repeat them in personal or commercial video edits without royalties or a music credit. An optional credit is “Music by Reel Editor.” The scores and synthesizer use the [project license](../../LICENSE). There are no external samples, presets, soundfonts or recordings.

| Track | Tempo and key | Bars and duration | Suggested cut |
| --- | --- | --- | --- |
| [Afterglow](../../site/assets/music/afterglow.mp3) | 100 BPM · D major | 12 bars · 28.800 s | Travel and open landscapes. Cut every 2.40 s. Let the percussion breathe at 18.00 s and reveal a wide shot on the lift at 19.20 s. |
| [Paper Planes](../../site/assets/music/paper-planes.mp3) | 80 BPM · F major | 8 bars · 24.000 s | Talking heads, process shots and quiet mornings. Cut every 3.00 s. Bring in the second scene when the piano answers at 12.00 s. |
| [Night Drive](../../site/assets/music/night-drive.mp3) | 125 BPM · F♯ minor | 16 bars · 30.720 s | Night scenes, sport and quick launches. Cut on the 0.48 s pulse. Switch to slow motion at 15.36 s and return to full speed at 23.04 s. |

All three are in 4/4. Use the decoded audio lengths above for repeats. The MP3 container can report an extra 24 ms for encoder padding. An MP3 decoder that honors gapless metadata removes that padding. Reverb and delay wrap across the seam. Apply fades only at the beginning and end of the finished video.

## Rebuild locally

Use Python 3.11 or newer with NumPy and SciPy, plus FFmpeg with its libmp3lame encoder on your path. Run from the repository root.

```sh
python3 -B tools/music/render.py
```

That command writes all three stereo 48 kHz, 192 kbps MP3s to `site/assets/music` and checks their decoded length, size, level and loop seam. To render one score into another folder and inspect frequency and stereo measurements, use this command.

```sh
python3 -B tools/music/render.py afterglow --output /tmp/reel-music --verbose
```

[score.py](score.py) holds the notes and arrangements. [studio.py](studio.py) generates the instruments, drums and ambience from oscillators and seeded noise. [render.py](render.py) encodes and measures the results. The scripts need no network access. The included MP3s were built with Python 3.12.14, NumPy 2.3.5, SciPy 1.17.0 and FFmpeg 7.1.5. Fixed seeds recreate each performance. Different numerical libraries or encoder versions can produce slightly different bytes.
