"""Small deterministic stereo synthesizer and circular mixer. No sample inputs."""

import math
import numpy as np
from scipy import ndimage, signal

RATE = 48000
TAU = np.float32(math.tau)


def timebase(seconds):
    return np.arange(round(seconds * RATE), dtype=np.float32) / RATE


def db(x):
    return 20 * np.log10(np.maximum(x, 1e-12))


def rms(x):
    return np.sqrt(np.mean(x**2))


def hz(midi):
    return 440 * 2 ** ((midi - 69) / 12)


def env(t, attack, gate, release):
    """Smooth attack and a tail that reaches zero before the voice is discarded."""
    attack_curve = np.minimum(1, t / attack)
    tail = np.clip((t - gate) / release, 0, 1)
    return attack_curve * (1 - tail)**3


def filt(x, cutoff, kind='low', order=2, wrap=False):
    sos = signal.butter(order, cutoff, btype=kind, fs=RATE, output='sos')
    z = np.concatenate((x[-RATE:], x)) if wrap else x
    return signal.sosfilt(sos, z, axis=0)[-len(x):].astype(np.float32)


def soft_saw(phase, bright):
    """Fourier series with partial n weighted by bright**(n-1)/n."""
    return np.arctan2(bright * np.sin(phase), 1 - bright * np.cos(phase)) / bright


def drum_noise(rng, t, low, high):
    x = filt(rng.standard_normal(len(t), dtype=np.float32), (low, high), 'bandpass')
    return x / (rms(x) * 3.4)


def room(x, rng, decay, first, tone):
    """Stereo ambience. Generate early reflections, then a diffuse, darker tail."""
    t = timebase(decay * 1.2)
    age = np.maximum(t - first, 0)
    stereo = np.empty_like(x)
    for ch in range(2):
        ir = rng.standard_normal(len(t), dtype=np.float32)
        ir *= np.minimum(1, age / 0.04) * np.exp(-6.91 * age / decay)
        ir = filt(ir, (240, tone), 'bandpass')
        ir /= np.linalg.norm(ir)
        for delay, g in ((.009, .23), (.025, -.19), (.040, .14), (.057, -.11)):
            ir[round((first + delay + rng.uniform(-.004, .004)) * RATE)] += g
        send = .68 * x[:, ch] + .32 * x[:, 1 - ch]
        # Circular convolution keeps tails and the first downbeat in the same room.
        z = signal.fftconvolve(send, ir)
        stereo[:, ch] = z[:len(send)]
        stereo[:len(z) - len(send), ch] += z[len(send):]
    return stereo


class Studio:
    def __init__(self, bpm, bars, seed):
        self.bpm, self.bars = bpm, bars
        self.beat = 60 / bpm
        self.n = round(RATE * 4 * bars * self.beat)
        self.rng = np.random.default_rng(seed)
        self.tracks = {k: np.zeros((self.n, 2), np.float32)
                       for k in ('kick', 'snare', 'hats', 'bass', 'pad', 'keys', 'lead', 'fx')}
        self.duck = np.zeros(self.n, dtype=np.float32)

    def save(self, bus, beat, x, volume=1., pan=0., offset=0.):
        """Pan a voice then wrap its release onto the front of the loop."""
        y = self.tracks[bus]
        i = round((beat * self.beat + offset) * RATE) % self.n
        gain = volume * np.sqrt(np.array([1 - pan, 1 + pan], np.float32))
        z = (x[:, None] if x.ndim == 1 else x) * gain
        n = min(len(z), self.n - i)
        y[i:i+n] += z[:n]
        y[:len(z)-n] += z[n:]

    def kick(self, beat, v=1., style='indie'):
        # Drum membrane with a fast beater, a slower pitch fall and a tuned tail.
        end, tail, hit, click = {'indie': (54, .110, 76, .28),
                                 'dust': (62, .091, 66, .19),
                                 'house': (47, .119, 88, .32)}[style]
        t = timebase(.58)
        phase = TAU * (end * t + hit * .022 * (1 - np.exp(-t/.022))
                       + .62 * (1 - np.exp(-t/.0029)))
        x = np.sin(phase) * np.exp(-t/tail)
        x += .12 * np.sin(2 * phase - .25) * np.exp(-t/.058)
        x += click * (drum_noise(self.rng, t, 1500, 7000)
                      + .6 * np.sin(phase * 3.65)) * np.exp(-t/.005)
        x = np.tanh(1.5 * x) * env(t, .00065, .34, .24)
        if style == 'dust':
            x = filt(x, 3100)
        self.save('kick', beat, x, v)
        # A little look-ahead to clear room before each beater arrives.
        pump = np.minimum(1, t/.006) * np.exp(-np.maximum(0, t-.054)/.075)
        i = round((beat * self.beat - .006) * RATE)
        ix = np.arange(i, i + len(t)) % self.n
        self.duck[ix] = np.maximum(self.duck[ix], v * pump)

    def snare(self, beat, v=1., style='indie', pan=0.):
        hz0, length, noise_v, spread = {'indie': (196, .087, .72, .012),
                                         'dust': (178, .071, .55, .006),
                                         'house': (211, .098, .82, .009)}[style]
        t = timebase(.49)
        phase = TAU * (hz0 * t + .76 * (1 - np.exp(-t/.009)))
        tone = (.44 * np.sin(phase) + .18 * np.sin(1.57 * phase)
                + .075 * np.sin(3.93 * phase)) * np.exp(-t/.044)
        tone += .22 * np.sin(phase * 6.68) * np.exp(-t/.009)
        slap = np.zeros_like(t)
        for i in range(4):
            a = np.maximum(t - i * spread, 0)
            slap += (a > 0) * np.exp(-a/(.005 if i < 3 else length)) * (1 if i != 1 else .68)
        for channel in (-1, 1):
            clap = drum_noise(self.rng, t, 900, 3600) * slap
            wire = drum_noise(self.rng, t, 5100, 11500) * np.exp(-t/.078)
            x = tone + noise_v * clap + .28 * wire
            x = np.tanh(1.35 * x) * env(t, .0005, .34, .15)
            self.save('snare', beat, x, .43 * v, channel * .55 + pan,
                      offset=.003 + channel * .00042)

    def hat(self, beat, v, pan, decay=.035, shaker=False):
        t = timebase(6 * decay)
        if shaker:
            metal = drum_noise(self.rng, t, 4900, 14300)
            x = metal * np.exp(-t/decay) * env(t, .012, 4*decay, 2*decay)
        else:
            # Inharmonic metallic modes, with a sizzle behind the initial strike.
            p = t * TAU * self.rng.uniform(.978, 1.022)
            modes = sum(np.sin(f * p + self.rng.uniform(0, 6.28))
                        for f in (4101, 5327, 6433, 7281, 8999, 10362))
            x = drum_noise(self.rng, t, 6750, 16000) + .061 * modes * np.exp(-t/.023)
            x *= np.exp(-t/decay) * env(t, .00065, 4*decay, 2*decay)
        self.save('hats', beat, x, v, pan, self.rng.uniform(-.003, .004))

    def block(self, beat, v, note, pan):
        t = timebase(.32)
        p = TAU * (hz(note) * t + .18 * (1 - np.exp(-t/.005)))
        x = .6 * np.sin(p) + .34 * np.sin(p * 1.498) + .17 * np.sin(p * 2.83)
        x += .7 * drum_noise(self.rng, t, 970, 6500) * np.exp(-t/.008)
        x *= np.exp(-t/.045) * env(t, .0011, .2, .12)
        self.save('hats', beat, x, v, pan, self.rng.uniform(-.005, .005))

    def bass(self, beat, note, length, v, style='indie', slide=0.):
        gate = length * self.beat
        t = timebase(gate + .092)
        f = hz(note)
        # Initial pitch settles onto the written note. Slide is in semitones.
        p = TAU * f * (t + (2**(slide/12) - 1) * .031 * (1 - np.exp(-t/.031)))
        if style == 'dust':
            p += .045 * np.sin(TAU * 4.3 * t)
            x = np.sin(p) + .66 * np.sin(2.002*p) * np.exp(-t/.33)
            x += .35 * np.sin(3.009*p) * np.exp(-t/.17)
            x += .19 * np.sin(5.034*p) * np.exp(-t/.067)
            x += .31 * drum_noise(self.rng, t, 330, 2200) * np.exp(-t/.019)
            x = np.tanh(x) * np.exp(-t/.49)
        elif style == 'house':
            bright = .46 + .46 * np.exp(-t/.079)
            x = .79*np.sin(p) + .49*soft_saw(2*p+.14, bright) + .08*np.sin(3*p)
            x = np.tanh(1.35 * x) * (.56 + .44 * np.exp(-t/.13))
        else:
            x = np.sin(p) + .35 * soft_saw(2*p + .23, .27 + .44 * np.exp(-t/.094))
            x = np.tanh(1.14 * x) * (.79 + .21*np.exp(-t/.25))
        self.save('bass', beat, x * env(t, .005, gate, .092), v)

    def pad(self, beat, notes, length, v, glow=.52, attack=.21):
        gate = length * self.beat
        t = timebase(gate + 1.23)
        amp = env(t, attack, gate, 1.23)
        for i, midi in enumerate(notes):
            pan = (.23, -.34, .47, -.57, .61)[i % 5]
            for j in (-1, 1):
                detune = self.rng.uniform(.026, .062) * j
                p = TAU * hz(midi + detune) * t + self.rng.uniform(0, math.tau)
                p += .21 * np.sin(TAU * self.rng.uniform(.19, .37) * t + i)
                bright = glow + .085 * np.sin(TAU * .41 * t + i + j)
                x = soft_saw(p, bright) + .11*np.sin(2.002*p+.7)
                self.save('pad', beat, x * amp, .65 * v, .53 * pan + .53 * j)

    def pluck(self, beat, note, length, v, pan=0., patch='glass', bend=0., bus='lead'):
        """Glass mallet, nylon string, electric piano, or a resonant dance pluck."""
        gate = length * self.beat
        att, release = {'glass': (.009, .83), 'nylon': (.0024, .32),
                        'piano': (.005, .47), 'neon': (.0036, .28)}[patch]
        t = timebase(gate + release)
        f = hz(note)
        pitch = (2**(bend/12) - 1) * .026 * (1 - np.exp(-t/.026))
        p = TAU * f * (t + pitch)
        p += .055 * np.sin(TAU * 4.68 * t) * np.minimum(1, t/.15)
        if patch == 'glass':
            p += .013 * np.sin(TAU * 1.83 * t)
            x = np.sin(p + 1.05 * np.sin(2.003*p) * np.exp(-t/.07))
            x += .52 * np.sin(1.0023*p + .15)
            x += .43 * np.cos(2.009*p) * np.exp(-t/.31)
            x += .21 * np.sin(3.0007*p) * np.exp(-t/.17)
            x += .13 * np.sin(4.19*p) * np.exp(-t/.101)
            x += .124 * soft_saw(3.012*p, .48) * np.exp(-t/.26)
            x += .064 * np.sin(5.035*p) * np.exp(-t/.082)
            x *= .66 * np.exp(-t/.63)
        elif patch == 'nylon':
            # Stiffness makes progressively higher partials increasingly sharp.
            x = np.sin(p) + .59 * np.sin(2.001*p) * np.exp(-t/.307)
            for ratio, vol in ((3.006, .32), (4.015, .17), (5.024, .22),
                               (6.04, .092), (8.097, .054), (10.18, .04)):
                x += vol * np.sin(p*ratio) * np.exp(-t/(.54 / ratio))
            nail = drum_noise(self.rng, t, 1600, 5300)
            x += .39 * nail * np.exp(-t/.014)
            x = np.tanh(x) * np.exp(-t/.492)
        elif patch == 'piano':
            # Soft felt attack, bright tine, and slower beating around the pickup.
            p += f * .00046 * np.sin(TAU * .86 * t)
            x = np.sin(p + min(1.42, v*7.6) * np.exp(-t/.25) * np.sin(p*2.002))
            x += .21 * np.cos(2.006*p) * np.exp(-t/.86)
            x += .14 * np.sin(5.012*p) * np.exp(-t/.24)
            x += .22 * drum_noise(self.rng, t, 350, 2700) * np.exp(-t/.015)
            x = np.tanh(1.25*x) * np.exp(-t/1.48) * (1 + .07*np.sin(TAU*4.1*t))
        else:
            bright = .30 + .61 * np.exp(-t/.096)
            x = .56 * soft_saw(p, bright) + .31 * soft_saw(1.0041*p+.43, bright)
            x += .29 * soft_saw(.995*p-.18, bright)
            x += .25 * np.sin(2.0004*p+.21) * np.exp(-t/.45)
            x = np.tanh(1.47*x) * (.31 + .69 * np.exp(-t/.21))
        self.save(bus, beat, x * env(t, att, gate, release), v, pan)

    def swell(self, beat, beats, v, down=False):
        length = self.beat * beats
        t = timebase(length)
        y = t / length if down else 1 - t / length
        edge = env(t, .026, length - .052, .052)
        for j in (-1, 1):
            x = drum_noise(self.rng, t, 1950, 13300)
            x = x * np.exp(-y*5) + .75 * filt(x, 2200) * np.exp(-y*2)
            self.save('fx', beat if down else beat - beats, x * edge, v, j * .75)

    def mix(self, style, debug=False):
        # Pump, ping-pong delay in beats, plate length, and tone.
        depth, echo, decay, tone = {'indie': (.52, .75, 2.65, 8300),
                                    'dust': (.25, .5, 1.14, 4400),
                                    'house': (.91, .75, 2.05, 6800)}[style]
        x = self.tracks
        # Relative balances of the low end, kit and accompaniment before the sends.
        gains = {'indie': (.77, 1.37, 1.25, .73, 1., 1.16, 1.03, 1.36),
                 'dust': (.79, 1.47, 1.42, .84, 1., 1., .86, 1.),
                 'house': (.69, 1.24, 1.12, .91, 1., 1.19, 1.48, 1.19)}
        for group, level in zip(x, gains[style]):
            x[group] *= level
        x['pad'] = filt(x['pad'], (152, 4600), 'bandpass', wrap=True)
        x['keys'] = filt(x['keys'], 130, 'high', wrap=True)
        x['lead'] = filt(x['lead'], 186, 'high', wrap=True)
        if style == 'dust':
            x['snare'] = filt(x['snare'], 5800, wrap=True)
            x['hats'] = filt(x['hats'], 10700, wrap=True)
            # A rotating, slightly unstable tape head on the keys.
            t = np.arange(self.n)
            p = t * 2 * math.pi / self.n
            for ch in (0, 1):
                delay = 155 + 36 * np.sin(14*p + ch*2) + 2.7 * np.sin(97*p)
                wet = np.interp(t-delay, t, x['keys'][:, ch], period=self.n)
                x['keys'][:, ch] = .8*x['keys'][:, ch] + .35*wet
        if style == 'house':
            # A pair of short chorus returns behind a centered, dry synth lead.
            t = np.arange(self.n)
            for ch in (0, 1):
                motion = 39*np.sin(2*math.pi * 17 * t/self.n + 2.8*ch)
                wet = np.interp(t-(529+231*ch+motion), t, x['lead'][:, ch], period=self.n)
                x['lead'][:, ch] += .34 * wet
        delay = filt(x['lead'], (390, 5800), 'bandpass', wrap=True)
        delay = delay.mean(axis=1) + .11*x['keys'].mean(axis=1)
        echoes = np.zeros_like(x['lead'])
        for i, level in enumerate((.36, .206, .12, .062), 1):
            echoes[:, i % 2] += level * np.roll(delay, round(self.beat * RATE * i * echo))
        x['delay'] = echoes * (.53 if style == 'dust' else 1)
        send = .27*x['lead'] + .115*x['keys'] + .103*x['snare'] + .041*x['hats']
        send += .13*x['delay'] + .19*x['pad']
        send *= {'indie': 1., 'dust': .54, 'house': .78}[style]
        x['space'] = room(send, self.rng, decay, .029, tone)
        for key, weight in (('bass', 1), ('pad', 1), ('keys', .81), ('lead', .45),
                            ('space', .7), ('delay', .56)):
            x[key] *= (1 - depth * weight * self.duck)[:, None]
        if debug:
            print('Track levels, dBFS RMS:', {k: round(float(db(rms(z))), 1) for k,z in x.items()})
        total = sum(x.values())
        # Open the presence band on bright tracks to carry the groove on a phone.
        if style != 'dust':
            total += (.37 if style == 'indie' else .24) * filt(total, 1150, 'high', 1, True)
        if style == 'dust':
            total = filt(total, 11200, order=3, wrap=True)
        return filt(total, 27, 'high', order=3, wrap=True)


def loudness(x):
    """Integrated BS.1770 loudness for an unbroken music bed, in LUFS."""
    # The standardized K-weighting biquads at this project's fixed 48 kHz.
    sos = [[1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, .73248077421585],
           [1, -2, 1, 1, -1.99004745483398, .99007225036621]]
    y = signal.sosfilt(sos, np.concatenate((x[-RATE:], x)), axis=0)[RATE:]
    return -0.691 + 10*np.log10(np.mean(np.sum(y**2, axis=1)))


def master(x, target=-15.0):
    """Gentle linked stereo compression, soft saturation and a peak ceiling."""
    # Keep the sub band centered even if room reflections add side energy there.
    side = filt(.5*(x[:, 0] - x[:, 1]), 135, wrap=True)
    x[:, 0] -= side
    x[:, 1] += side
    level = ndimage.uniform_filter1d(np.mean(x**2, axis=1), round(RATE*.14), mode='wrap')
    reduction = (1 + np.maximum(level, 0)/.079)**(-.22)
    x = np.tanh(x * reduction[:, None] * .9)
    x *= 10**((target - loudness(x))/20)
    # Look ahead on both ends of the loop, and never clip channels independently.
    peaks = ndimage.maximum_filter1d(np.max(np.abs(x), axis=1), round(RATE*.032), mode='wrap')
    gain = np.minimum(1, 10**(-2.1/20) / np.maximum(peaks, .01))
    x *= ndimage.uniform_filter1d(gain, round(RATE*.028), mode='wrap')[:, None]
    return x
