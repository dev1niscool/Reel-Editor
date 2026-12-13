"""Render one or more original loops, then check the decoded MP3s."""

import argparse
from pathlib import Path
import subprocess

import numpy as np
from scipy import signal

import score
from studio import RATE, db, loudness, master, rms


SCORES = {'afterglow': score.afterglow, 'paper-planes': score.paper_planes,
          'night-drive': score.night_drive}
DEST = Path(__file__).resolve().parents[2] / 'site' / 'assets' / 'music'


def ffmpeg(args, data=None):
    return subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-loglevel', 'error', *args],
                          input=data, check=True, stdout=subprocess.PIPE).stdout


def encode(path, x):
    ffmpeg(['-f', 'f32le', '-ar', str(RATE), '-ac', '2', '-i', 'pipe:0', '-map_metadata', '-1',
            '-c:a', 'libmp3lame', '-b:a', '192k', '-compression_level', '0',
            '-write_xing', '1', '-id3v2_version', '0', '-y', str(path)],
           np.asarray(x, dtype='<f4').tobytes())


def decode(path):
    audio = ffmpeg(['-i', str(path), '-f', 'f32le', 'pipe:1'])
    return np.frombuffer(audio, dtype='<f4').reshape(-1, 2)


def report(path, s, verbose):
    x = decode(path)
    if len(x) != s.n or path.stat().st_size >= 1_000_000:
        raise ValueError('Wrong gapless duration or file size')
    peak = db(np.max(np.abs(signal.resample_poly(x, 4, 1, axis=0))))
    seam = np.max(np.abs(x[0] - x[-1]))
    lufs = loudness(x)
    print(f'{path.name}: {s.bpm} BPM, {len(x)/RATE:.2f} s, {path.stat().st_size} bytes, '
          f'{lufs:.1f} LUFS, {peak:.1f} dBTP, seam {db(seam):.1f} dBFS')
    if verbose:
        print('Stereo correlation', round(float(np.corrcoef(x.T)[0,1]), 3))
        print('Bar RMS (dBFS)', np.round(db(np.sqrt(np.mean(x.reshape(s.bars,-1)**2, axis=1))), 1))
        print('Seam step / RMS step', round(float(seam/rms(np.diff(x,axis=0))), 3))
        f, psd = signal.welch(x, RATE, nperseg=16384, axis=0)
        edges = (0, 35, 70, 140, 280, 560, 1120, 2240, 4480, 8960, 17920)
        for lo, hi in zip(edges, edges[1:]):
            power = psd[(f >= lo) & (f < hi)].sum(axis=0).mean() * f[1]
            print(f'{lo:>5}–{hi:<5} Hz: {db(np.sqrt(power)):.1f} dBFS')
    if peak > -1 or not -16 < lufs < -14 or seam > rms(np.diff(x,axis=0))*4:
        raise ValueError('Check master level or loop boundary')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tracks', nargs='*', help=', '.join(SCORES))
    parser.add_argument('--output', default=DEST, type=Path)
    parser.add_argument('--verbose', action='store_true')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for name in args.tracks or list(SCORES):
        if name not in SCORES:
            parser.error('Unknown track ' + name)
        s, style = SCORES[name]()
        master_audio = master(s.mix(style, args.verbose))
        out = args.output / (name + '.mp3')
        encode(out, master_audio)
        report(out, s, args.verbose)


if __name__ == '__main__':
    main()
