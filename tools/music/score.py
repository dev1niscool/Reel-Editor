"""Original short scores. Coordinates are beats within a 4/4 bar and MIDI notes."""

import numpy as np

from studio import Studio, filt


def tune(s, start, notes, patch, level, pan=0., bus='lead'):
    for at, note, length, strength, *bend in notes:
        s.pluck(start + at, note, length, strength * level, pan, patch,
                bend[0] if bend else 0, bus=bus)


def afterglow():
    """12 bars. A glass melody against picked strings, then a rising third phrase."""
    s = Studio(100, 12, seed=41603)
    # Low pedal notes, pad voicing, and the four individually picked strings.
    chords = [
        (31, (50, 54, 57, 59), (55, 62, 66, 69)),  # Gmaj9
        (30, (50, 57, 62, 64), (54, 62, 64, 69)),  # Dadd9 / F#
        (35, (50, 54, 57, 62), (59, 62, 66, 69)),  # Bm7
        (33, (52, 57, 62, 71), (57, 64, 69, 71)),  # Asus4(add9)
    ]
    # A sigh, the high answer, then a pickup that leads back to bar one.
    melody = [
        [(0,69,.64,1), (.75,71,.42,.84), (1.5,74,1.25,1.05,-2), (3.25,71,.36,.63)],
        [(0,69,1,.92), (1.5,66,.65,.83), (2.5,64,.39,.69), (3,62,.83,.82)],
        [(.5,66,.65,.94), (1.25,69,.44,.75), (2,71,1.31,1,-1)],
        [(0,69,.76,.9), (1,64,.79,.84), (2.5,61,.56,.71), (3.5,64,.38,.6)],
        [(0,69,.64,1), (.75,71,.43,.86), (1.5,74,1.16,1,-2), (3,76,.76,.76)],
        [(0,78,.93,.87,-2), (1.5,76,.4,.71), (2,74,1.24,.9), (3.5,69,.32,.57)],
        [(.5,66,.59,.87), (1.25,69,.43,.76), (2,71,.68,1), (3,74,.69,.88)],
        [(0,73,.8,.89), (1,69,.79,.85), (2.5,64,1.07,.9)],
        [(0,71,.69,1,-2), (.75,74,.57,.84), (1.5,78,1.35,.88), (3,76,.69,.74)],
        [(0,74,1.41,.98), (2,69,.78,.86), (3,66,.68,.77)],
        [(0,69,.68,.96), (.75,71,.39,.84), (1.5,74,1.2,.89), (3,71,.66,.86)],
        [(0,69,.87,.89), (1,64,.78,.82), (2.5,61,.44,.69), (3,64,.38,.75), (3.5,66,.37,.79)],
    ]
    for bar in range(s.bars):
        a = 4 * bar
        root, voicing, strings = chords[bar % 4]
        end = bar % 4 == 3
        s.pad(a-.025, voicing, 3.8 if not end else 2, .072, glow=.65)
        if end:
            s.pad(a+1.96, (52, 57, 61, 71), 1.86, .066, attack=.098)
        # Staggered fingerpicking. Each second bar reverses the picking direction.
        pattern = (0,1,3,2,1,2,3,1) if bar % 2 == 0 else (0,2,1,3,2,1,3,2)
        for i, ix in enumerate(pattern):
            if i in (4, 7) and end:
                continue
            when = a + i/2 + (.022 if i%2 else 0) + s.rng.uniform(-.008, .008)
            gain = (.144, .101, .118, .082, .13, .10, .092, .074)[i]
            s.pluck(when, strings[ix], .88, gain, -.42 + ix*.14, 'nylon', bus='keys')
        # A distant second player strums on the upstroke in the later phrases.
        if 4 <= bar <= 6 or bar >= 9:
            for when in (1.48, 3.48):
                for i, pitch in enumerate(reversed(strings[1:])):
                    s.pluck(a+when+.018*i, pitch, .37, .071, .61, 'nylon', bus='keys')
        tune(s, a, melody[bar], 'glass', .222, .075)
        if bar in (0, 1, 4, 5, 8, 9):
            for beat, pitch, length, gain, *_ in melody[bar][:3]:
                s.pluck(a+beat+.015, pitch+12.06, length*.62, gain*.049, -.63,
                        'nylon', bus='keys')
        if 8 <= bar <= 10:
            tune(s, a, [(t,m-12,d,g) for t,m,d,g,*_ in melody[bar]], 'glass', .095, -.27)
        notes = [(0, root, 1.26), (1.5, root+12, .37), (2, root, .65), (2.75, root+7, .62)]
        if end:
            notes = [(0, root, 1.36), (1.5, root+7, .39), (2, root, 1.21)]
        elif bar in (2, 6, 10):
            notes += [(3.5, root-1, .32)]
        for t, m, length in notes:
            s.bass(a+t, m, length, .389 if m == root else .285, slide=-.3)
        kicks = (0, 1.5, 2.75) if not bar % 2 else (0, .75, 2, 2.75)
        if end:
            kicks = (0, 1.5, 2)
        for t in kicks:
            if bar == 7 and t == 2:
                continue
            s.kick(a+t, .98 if t == 0 else .84)
        for t in (1, 3):
            if not (t == 3 and bar == 7):
                s.snare(a+t+.009, .92 if t == 1 else 1.)
        if end and bar != 7:
            s.block(a+3.25, .17, 72, .32)
            s.block(a+3.52, .16, 69, -.1)
            s.block(a+3.75, .23, 66, -.43)
        else:
            s.block(a+2.25, .12, 74, .43)
            if bar % 2:
                s.snare(a+3.75, .32, pan=-.31)
        for i in range(16):
            if (i >= 13 and end) or (i >= 8 and bar == 7):
                break
            v = (.14, .063, .228, .105)[i%4] * s.rng.uniform(.87, 1.09)
            s.hat(a+i*.25+(.022 if i%2 else .009), v, .36, .048, True)
            if i%4 == 2:
                s.hat(a+i*.25, .156, -.45, .067 if i == 10 else .031)
        if bar in (0, 4, 8):
            s.swell(a, 3.2, .145, True)
            s.swell(a, 2 if bar != 8 else 3.5, .13)
        if bar in (4, 8):
            s.pluck(a-.01, 81, 1.8, .065, -.51, 'glass', bus='keys')
    return s, 'indie'


def paper_planes():
    """8 bars. A swung Rhodes line, chromatic bass pickups and brushed rim hits."""
    s = Studio(80, 8, seed=14619)
    # Two voicings per bar. The low part emerges from the finger-style bass.
    changes = [
        ((52,57,60,67), (52,57,60,67)),   # Fmaj9
        ((50,55,58,64), (49,55,58,64)),   # Em7b5 / A7b9
        ((53,57,60,64), (53,57,60,64)),   # Dm9
        ((53,59,64,69), (53,59,62,67)),   # G13 / G7
        ((53,58,62,69), (53,58,62,69)),   # Gm9
        ((53,58,62,67), (52,58,62,69)),   # C9sus / C13
        ((52,57,60,67), (53,57,60,64)),   # Fmaj9 / Dm9
        ((53,58,62,69), (52,58,62,69)),   # Gm9 / C13
    ]
    melody = [
        [(.56,72,.3,.92), (1,69,.88,1), (2.55,67,.29,.78), (3,65,.43,.92),
         (3.58,67,.28,.66)],
        [(0,70,.78,.9), (1.57,67,.25,.68), (2,64,.76,.83),
         (3.08,61,.34,.78), (3.57,64,.31,.65)],
        [(.03,65,.78,1), (1.55,69,.33,.87), (2.05,72,.85,.91), (3.59,76,.34,.76)],
        [(0,74,.77,.88), (1.09,71,.33,.71), (1.58,69,.95,.84), (3.07,67,.31,.62)],
        [(.56,74,.33,.89), (1.04,70,.83,.97), (2.57,69,.28,.78), (3,67,.85,.87)],
        [(.12,65,.62,.76), (.82,67,.15,.49), (1.02,70,.63,.86),
         (2.07,69,.74,.91), (3.59,67,.22,.64)],
        [(0,65,.82,.91), (1.1,69,.37,.73), (1.58,72,.38,.9),
         (2.07,76,.93,.85), (3.59,72,.23,.64)],
        [(.03,70,.64,.85), (1,69,.31,.79), (1.57,67,.79,.9), (2.83,64,.45,.84),
         (3.56,67,.31,.62)],
    ]
    # Bass syncopations hold the swing together. A final low approach turns around.
    bass = [
        [(0,29,1.36), (1.56,36,.41), (2.08,40,.73), (3.54,29,.38)],
        [(0,28,.95), (1.54,40,.35), (2,33,1.22), (3.57,37,.3)],
        [(0,38,1.45), (1.57,33,.39), (2.05,36,.96), (3.59,37,.28)],
        [(0,31,1.59), (1.82,38,.48), (2.55,35,.69), (3.56,34,.39)],
        [(0,31,1.19), (1.54,38,.45), (2.09,41,.69), (3.55,37,.38)],
        [(0,36,1.22), (1.54,31,.38), (2.06,34,.66), (3.53,28,.37)],
        [(0,29,1.34), (1.55,36,.38), (2,38,1.13), (3.57,32,.34)],
        [(0,31,1.31), (1.56,33,.38), (2,36,.77), (3.09,40,.24), (3.61,28,.3)],
    ]
    for bar, voices in enumerate(changes):
        a = 4 * bar
        stabs = [(0, 1.13, 1.), (1.58, .26, .55), (2.05, 1.08, .86)]
        if bar in (0, 2, 4):
            stabs = [(0, 1.78, 1.), (2.57, .56, .76), (3.54, .29, .46)]
        for when, duration, strength in stabs:
            chord = voices[when >= 2]
            for i, pitch in enumerate(chord):
                at = a + when + .013*i + s.rng.uniform(-.012, .011)
                vol = .146 * strength * s.rng.uniform(.8, 1.04)
                s.pluck(at, pitch-.04, duration, vol, -.38 + .24*i, 'piano', bus='keys')
        tune(s, a+.016, melody[bar], 'piano', .302, .07)
        # Quiet guitar replies at the ends of the piano phrases.
        if bar in (1, 3, 5, 7):
            for time, pitch, gain in ((2.28, voices[1][2]+12, .121),
                                      (2.54, voices[1][1]+12, .139),
                                      (3.12, voices[1][0]+12, .114)):
                s.pluck(a+time, pitch, .62, gain, -.59, 'nylon', bus='keys')
        if bar < 7:
            s.pad(a+.03, voices[0][:3], 1.53, .041, glow=.34, attack=.36)
        for when, note, length in bass[bar]:
            s.bass(a + when, note, length, .57 if length > 1 else .48, 'dust', slide=-.53)
        kicks = [(0,1), (1.56,.88), (2.05,.86), (3.8,.51)] if bar % 2 == 0 else [
            (0,.98), (.54,.68), (2.55, .91)]
        if bar == 7:
            kicks = [(0, 1), (1.56, .71), (2.04, .85)]
        for when, level in kicks:
            s.kick(a+when, level, 'dust')
        for when in (1, 3):
            if bar == 7 and when == 3:
                continue
            s.snare(a+when+.027, .91, 'dust', pan=-.13)
            s.block(a+when+.025, .22, 72, .1)
        if bar % 2 == 0:
            s.snare(a+.81, .28, 'dust', pan=.28)
            s.snare(a+2.81, .21, 'dust', pan=.3)
        if bar in (3, 7):
            for when, level in [(3.27,.48), (3.55,.52), (3.83,.32)]:
                s.snare(a+when, level, 'dust', pan=.27)
        for i in range(8):
            at = a + i//2 + (.565 if i%2 else .018)
            s.hat(at, (.237 if i%2 else .168) * s.rng.uniform(.8,1.06), .39,
                  .092 if i == 5 and bar%2 else .041)
            s.hat(at+.018, .092, -.56, .053, True)
        for when in (.82, 2.28, 3.83):
            s.hat(a+when, .13, -.29, .021)
    # A continuous, deliberately quiet layer of simulated tape and room noise.
    for j in (-1, 1):
        noise = s.rng.standard_normal(s.n, dtype=np.float32)
        air = filt(noise, (920, 9300), 'bandpass', wrap=True)
        s.save('fx', 0, air, .0057, .75*j)
        for _ in range(32):
            dust = np.zeros(960, dtype=np.float32)
            dust[0] = 1
            dust[12] = -.44
            s.save('fx', s.rng.uniform(0, 32), filt(dust, (490,6300), 'bandpass'),
                   s.rng.uniform(.013, .075), .48*j)
    return s, 'dust'


def night_drive():
    """16 bars. A four-note hook, offbeat sub, then a half-time turn into the lift."""
    s = Studio(125, 16, seed=50438)
    chords = [
        (30, (52,57,61,68), (54,61,64,69)),  # F#m9
        (38, (50,54,61,64), (54,57,61,66)),  # Dmaj9
        (33, (52,57,61,71), (52,59,64,69)),  # Aadd9
        (28, (52,56,59,61), (52,56,59,64)),  # E6
        (37, (49,53,59,68), (53,56,59,61)),  # C#7
    ]
    signatures = [
        [(0,73,.33,1,-1), (.75,73,.33,.78), (1.5,76,.33,.83), (2,78,.92,.97,-2),
         (3.25,76,.28,.62), (3.5,73,.32,.76)],
        [(.5,69,.78,.94), (1.5,66,.37,.79), (2.25,69,.37,.74), (3,73,.72,.87)],
        [(0,73,.33,1), (.75,73,.33,.78), (1.5,76,.33,.86), (2,71,.81,.98,2),
         (3.5,69,.31,.75)],
        [(0,68,.84,.96,-1), (1.5,71,.48,.84), (2.25,73,.53,.79), (3,71,.39,.86)],
    ]
    high_answer = [
        [(.5,76,.33,.78), (1,78,.33,.89), (1.75,81,.61,.74),
         (2.5,78,.66,.92), (3.5,76,.39,.78)],
        [(0,73,.8,.93), (1.25,71,.32,.73), (1.75,69,.51,.9),
         (2.75,66,.48,.85), (3.5,69,.42,.81)],
    ]
    breakdown = [
        [(0,66,1.26,.92), (1.5,69,1.27,.79), (3,73,.8,.92)],
        [(.5,71,1.1,.95), (2,68,1.25,.86), (3.5,64,.45,.7)],
        [(0,66,.38,1), (.75,66,.3,.78), (1.5,69,.38,.91), (2,73,1.02,.92)],
        [(0,68,1,.93), (1.5,71,.52,.86), (2.25,73,.43,.84), (3,77,.61,.72,-1)],
    ]
    for bar, i in enumerate((0,1,2,3, 0,1,2,3, 1,3,0,4, 0,1,2,3)):
        a = bar * 4
        root, chord, steps = chords[i]
        thin = 8 <= bar <= 9
        last = bar % 4 == 3
        s.pad(a-.06, chord, 3.83, .083 if thin else .068, glow=.73, attack=.13)
        if bar >= 12:
            s.pad(a, tuple(n+12 for n in chord[:3]), 3.56, .034, glow=.59, attack=.17)
        order = (0,1,2,3, 1,2,3,0, 2,0,1,3, 0,3,2,1)
        for n, ix in enumerate(order):
            if (thin and n%2) or (last and n >= 13):
                continue
            v = (.051, .067, .113, .076)[n%4]
            t = a + n/4 + (.012 if n%2 else 0)
            pan = (-.6, .23, .51, -.26)[n%4]
            patch = 'glass' if thin else 'neon'
            s.pluck(t, steps[ix], .26, v * s.rng.uniform(.91, 1.09), pan, patch, bus='keys')
        if bar in (4, 5, 6, 12, 13, 14):
            for n in (0, 2, 3):
                for ix, pitch in enumerate(chord[1:]):
                    s.pluck(a+n+.5, pitch, .25, .078, (.62, -.68, .1)[ix],
                            'neon', bus='keys')
        lead = signatures[bar%4]
        if bar in (6, 7, 14, 15):
            lead = high_answer[bar%2]
        if 8 <= bar <= 11:
            lead = breakdown[bar%4]
        tune(s, a, lead, 'glass' if thin else 'neon', .222, -.07)
        if bar in (4, 5, 6, 7, 12, 13, 14, 15):
            low = [(t, pitch-12+.07, length, v) for t,pitch,length,v,*_ in lead]
            tune(s, a+.012, low, 'neon', .103, .24)
        if thin:
            s.bass(a, root, 2.73, .37, 'indie')
            s.bass(a+3, root+7, .82, .29, 'indie')
        else:
            for n in range(4):
                if last and n == 3:
                    continue
                s.bass(a+n+.414, root, .443, .482, 'house', slide=.25)
                if n in (0,2):
                    s.bass(a+n+.88, root+12, .224, .257, 'house')
                if n in (1, 3):
                    s.bass(a+n+.152, root+7, .174, .284, 'house', slide=-.62)
            if last:
                s.bass(a+3.37, root+7, .33, .366, 'house')
        for n in range(4):
            if (thin and n in (1, 2, 3)) or (last and n == 3):
                continue
            s.kick(a+n, 1., 'house')
        for n in ((2,) if thin else (1, 3)):
            s.snare(a+n+.004, .92 if thin else 1.04, 'house')
        if bar in (3, 7, 11, 15):
            for n in range(4):
                s.snare(a+3.25+n*.125, .24+.104*n, 'house', pan=-.33+.16*n)
        if thin:
            for n in range(4):
                s.hat(a+n+.5, .157, .39, .11, True)
        else:
            for n in range(16):
                if n > 12 and last:
                    break
                at = a+n/4+(.016 if n%2 else 0)
                if n%4 == 2:
                    s.hat(at, .266, .23, .105 if n == 10 else .082)
                    s.hat(at+.006, .14, -.56, .032, True)
                elif n%2:
                    s.hat(at, .117 if n%4 == 1 else .172, -.46, .029)
                else:
                    s.hat(at, .153, .41, .028)
            for n in (.75, 2.25, 2.76):
                s.block(a+n, .078, steps[1]+12, .51 if n < 2 else -.45)
        if bar % 4 == 0:
            s.swell(a, 3.3, .19, True)
            s.swell(a, 3.85 if bar == 12 else 1.8, .15)
        if bar == 11:
            for n in range(12):
                s.snare(a+n*.25, .11+.023*n, 'house', pan=.28*np.sin(n))
    return s, 'house'
