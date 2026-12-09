#!/usr/bin/env python3
"""Synthesizes the film's background track, timed to its scene cuts.

python3 music.py music.wav

Everything is generated here with numpy: warm pads, a plucked arpeggio,
bass, soft drums, risers and hits on the cuts, and a convolution reverb.
The cut times match the scenes in index.html.
"""
import sys
import wave

import numpy as np

SR = 48000
DUR = 139.0
N = int(SR * DUR)
rng = np.random.default_rng(7)

BPM = 96
BEAT = 60 / BPM
BAR = 4 * BEAT
T0 = 9.6  # the logo lands on the first downbeat

CUTS = [15.6, 23, 35, 41.5, 53, 57.6, 65, 70.5, 85, 97, 106, 113, 123]
HITS = [9.6, 23, 75.6, 119.5, 131]
TEXT_BEATS = [0.4, 2.7, 5.0, 7.6]
KEY_PRESSES = [114.2 + i * .3 + .9 + i * .25 for i in range(6)]

# vi - IV - I - V in D major, two bars each
CHORDS = [
    (47, [59, 62, 66, 71]),  # Bm
    (43, [59, 62, 67, 71]),  # G
    (50, [57, 62, 66, 69]),  # D
    (45, [57, 61, 64, 69]),  # A
]


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def chord_at(t):
    if t < T0:
        return CHORDS[0]
    return CHORDS[int((t - T0) // (2 * BAR)) % 4]


def ramp(points):
    """Piecewise-linear automation over the whole track."""
    ts, vs = zip(*points)
    return np.interp(np.arange(N) / SR, ts, vs)


def add(buf, t, sig, pan=0.0):
    i = int(t * SR)
    if i >= N or i + len(sig) <= 0:
        return
    if i < 0:
        sig, i = sig[-i:], 0
    sig = sig[: N - i]
    l, r = np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4)
    buf[0, i : i + len(sig)] += sig * l * 1.414
    buf[1, i : i + len(sig)] += sig * r * 1.414


def tone(f, dur, partials, decay=None, detune=0.0):
    t = np.arange(int(dur * SR)) / SR
    out = np.zeros_like(t)
    for n, a in partials:
        ph = rng.uniform(0, 2 * np.pi)
        env = np.exp(-t * decay * n ** 0.7) if decay else 1.0
        out += a * env * np.sin(2 * np.pi * f * n * (1 + detune) * t + ph)
    return out


def adsr(n, a, r):
    e = np.ones(n)
    na, nr = min(n, int(a * SR)), min(n, int(r * SR))
    e[:na] = np.linspace(0, 1, na) ** 2
    e[n - nr :] *= np.linspace(1, 0, nr) ** 2
    return e


def lowpass(x, fc):
    """Zero-phase FFT low-pass with a soft knee."""
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    return np.fft.irfft(X / np.sqrt(1 + (f / fc) ** 4), len(x))


def highpass(x, fc):
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    return np.fft.irfft(X / np.sqrt(1 + (fc / np.maximum(f, 1)) ** 4), len(x))


pads = np.zeros((2, N))
plucks = np.zeros((2, N))
bass = np.zeros((2, N))
drums = np.zeros((2, N))
fx = np.zeros((2, N))

# ---- pads: one chord every two bars, overlapping crossfades
WARM = [(1, 1), (2, .45), (3, .22), (4, .12), (5, .07), (6, .04)]
t = 0.0
starts = [0.0] + [T0 + k * 2 * BAR for k in range(int((DUR - T0) / (2 * BAR)) + 1)]
for k, s in enumerate(starts):
    e = starts[k + 1] if k + 1 < len(starts) else DUR
    root, notes = chord_at(s + .01)
    length = e - s + 1.5
    for m in [root + 12] + notes:
        for d, p in ((-.003, -.6), (.003, .6)):
            sig = tone(hz(m), length, WARM, detune=d)
            add(pads, s - .2, sig * adsr(len(sig), 1.2, 1.6) * .05, p)
pads = np.stack([lowpass(c, 1800) for c in pads])

# ---- plucked arpeggio, eighth notes
PATTERN = [0, 2, 3, 1, 2, 3, 0, 1]
step = BEAT / 2
k = 0
t = T0
while t < 131:
    root, notes = chord_at(t + .01)
    m = notes[PATTERN[k % 8]] + 12
    accent = 1.0 if k % 4 == 0 else .7
    sig = tone(hz(m), 1.2, [(1, 1), (2, .5), (3, .25), (4, .12)], decay=4.5)
    sig *= adsr(len(sig), .004, .1)
    add(plucks, t, sig * .06 * accent, pan=.35 * np.sin(k * .9))
    k += 1
    t = T0 + k * step

# bell-like notes on the opening text beats and the key presses
for i, tb in enumerate(TEXT_BEATS):
    m = [71, 74, 78, 81][i]
    sig = tone(hz(m), 3.5, [(1, 1), (2.76, .35), (5.4, .15)], decay=1.4)
    add(plucks, tb, sig * adsr(len(sig), .003, .5) * .07, pan=-.3 + .2 * i)
for i, tk in enumerate(KEY_PRESSES):
    m = [78, 81, 83, 85, 86, 90][i]
    sig = tone(hz(m), 1.6, [(1, 1), (2.76, .3), (5.4, .1)], decay=3)
    add(plucks, tk, sig * adsr(len(sig), .002, .3) * .06, pan=-.5 + .2 * i)

# ---- bass: root on every eighth, short and round
k = 0
t = T0
while t < 131:
    root, _ = chord_at(t + .01)
    sig = tone(hz(root - 12), step * .95, [(1, 1), (2, .25)])
    sig *= adsr(len(sig), .008, .08) * np.exp(-np.arange(len(sig)) / SR * 3)
    add(bass, t, sig * (.16 if k % 2 == 0 else .1))
    k += 1
    t = T0 + k * step

# ---- drums
kick_env = np.zeros(N)


def kick(t, g=1.0):
    n = int(.5 * SR)
    tt = np.arange(n) / SR
    f = 45 + 80 * np.exp(-tt * 28)
    sig = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-tt * 7)
    add(drums, t, sig * .32 * g)
    i = int(t * SR)
    seg = np.exp(-tt * 6)[: N - i]
    kick_env[i : i + len(seg)] = np.maximum(kick_env[i : i + len(seg)], seg * g)


def hat(t, g=1.0, pan=.25):
    n = int(.09 * SR)
    sig = np.diff(rng.standard_normal(n + 1)) * np.exp(-np.arange(n) / SR * 55)
    add(drums, t, sig * .025 * g, pan)


def clap(t, g=1.0):
    n = int(.25 * SR)
    sig = highpass(rng.standard_normal(n), 900) * np.exp(-np.arange(n) / SR * 18)
    add(drums, t, sig * .05 * g, -.1)


beat = 0
t = T0
while t < 131:
    # drums rest for the cold open's tail, the 2,000-files drop and the keys breakdown
    playing = 15.6 <= t < 75.0 or 76.6 <= t < 113 or 123 <= t < 131
    if playing:
        kick(t, .85 if t < 35 else 1.0)
        if t >= 35:
            hat(t + BEAT / 2, .9)
            if beat % 4 in (1, 3) and t >= 41.5:
                clap(t, .8)
        if t >= 85 and t < 113:
            hat(t + BEAT / 4, .45, -.3)
            hat(t + 3 * BEAT / 4, .45, -.3)
    beat += 1
    t = T0 + beat * BEAT

# ---- transitions: risers into each cut, hits on the big moments
def riser(end, length, g=1.0):
    n = int(length * SR)
    sig = highpass(rng.standard_normal(n), 2500)
    env = np.linspace(0, 1, n) ** 3
    add(fx, end - length, sig * env * .035 * g, .0)


def hit(t, g=1.0):
    n = int(3.5 * SR)
    tt = np.arange(n) / SR
    f = 38 + 60 * np.exp(-tt * 14)
    boom = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-tt * 1.8)
    air = lowpass(rng.standard_normal(n), 5000) * np.exp(-tt * 3.5)
    add(fx, t, (boom * .5 + air * .05) * g)


for c in CUTS:
    riser(c, 1.0, .6)
riser(9.6, 2.2, 1.2)
riser(75.6, 1.2, 1.0)
riser(131, 2.0, 1.2)
for h in HITS:
    hit(h, .7 if h in (75.6, 119.5) else 1.0)

# ---- end: a long D major chord under the end card
for m in (38, 50, 57, 62, 66, 69, 74, 78):
    sig = tone(hz(m), 8.5, WARM)
    add(pads, 131, sig * adsr(len(sig), .05, 6) * np.exp(-np.arange(len(sig)) / SR * .35) * .045, rng.uniform(-.5, .5))

# ---- mix with automation
pad_g = ramp([(0, .6), (9.6, .8), (15.6, .85), (113, .9), (123, 1.0), (139, 1.0)])
pluck_g = ramp([(0, 1), (9.6, .7), (35, .9), (85, 1.0), (113, .7), (123, .9), (131, .9), (139, .9)])
bass_g = ramp([(0, 0), (15.6, 0), (17, .8), (35, 1.0), (113, 1.0), (113.4, .25), (123, .25), (123.4, 1.0), (139, 1)])
duck = 1 - .35 * kick_env

mix = pads * pad_g * duck + plucks * pluck_g + bass * bass_g * duck + drums + fx

# convolution reverb with a decorrelated stereo tail
ir_len = int(2.8 * SR)
tt = np.arange(ir_len) / SR
size = 1 << int(np.ceil(np.log2(N + ir_len)))
wet = np.zeros_like(mix)
send = pads * .6 + plucks * 1.0 + fx * .4 + drums * .15
for ch in range(2):
    ir = rng.standard_normal(ir_len) * np.exp(-tt * 2.4)
    ir = lowpass(ir, 6000)
    ir /= np.sqrt(np.sum(ir ** 2))
    wet[ch] = np.fft.irfft(np.fft.rfft(send[ch], size) * np.fft.rfft(ir, size), size)[:N]
mix = mix + wet * .35

mix = np.stack([highpass(c, 28) for c in mix])
mix *= ramp([(0, 0), (.3, 1), (DUR - 2.5, 1), (DUR, 0)])
# the film builds: lighter early, fullest in the diff and review scenes
mix *= ramp([(0, .6), (9.6, .75), (35, .8), (53, .9), (85, .95), (97, 1.0), (113, 1.0), (113.6, .75), (123, .85), (131, 1.0), (139, 1.0)])
mix = np.tanh(mix * 1.1) / 1.1
mix /= np.max(np.abs(mix)) / .89

pcm = (mix.T * 32767).astype("<i2")
with wave.open(sys.argv[1], "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm.tobytes())
