#!/usr/bin/env python3
"""
Animates FIG 02: a signal travels along each live trace in turn, from the host's
pad into the chip, the way memories flow into the one server. Planned (dashed)
traces stay still. The geometry mirrors boards/system.dc.html (CSS px).

Writes docs/assets[/dark]/system.webp next to the still system.png that
export.ts rendered (kept for prefers-reduced-motion).
Run after export.ts:  python3 docs/panels/src/traces.py
"""
import os, subprocess, tempfile
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '../../..'))
K = 2                      # export scale
FRAMES, MS = 40, 70
# Live traces as polylines from the host pad to the chip edge (CSS px).
LIVE = [
    [(196, 182), (300, 182), (300, 232), (388, 232)],
    [(196, 262), (388, 262)],
    [(196, 342), (300, 342), (300, 292), (388, 292)],
    [(816, 182), (712, 182), (712, 232), (624, 232)],
]
COLOURS = {'dark': (186, 245, 255), 'light': (0, 150, 190)}
GLOW = {'dark': (85, 213, 236), 'light': (11, 136, 166)}

def sample(poly, step=1.0):
    pts = []
    for (x0, y0), (x1, y1) in zip(poly, poly[1:]):
        n = max(1, int(np.hypot(x1 - x0, y1 - y0) / step))
        for i in range(n):
            t = i / n
            pts.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t))
    pts.append(poly[-1])
    return pts

PATHS = [sample(p) for p in LIVE]

for theme, sub in (('light', ''), ('dark', 'dark')):
    out_dir = os.path.join(ROOT, 'docs/assets', sub)
    base = Image.open(os.path.join(out_dir, 'system.png')).convert('RGBA')
    W, H = base.size
    with tempfile.TemporaryDirectory() as tmp:
        files = []
        for f in range(FRAMES):
            core = Image.new('L', (W, H), 0)
            d = ImageDraw.Draw(core)
            for i, pts in enumerate(PATHS):
                L = len(pts)
                # One trace at a time, in turn: keeps each frame's change small.
                slot = FRAMES // len(PATHS)
                g = f - i * slot
                if not 0 <= g < slot:
                    continue
                head = int(g / (slot - 1) * (L + 36))          # run in, and out through the chip edge
                for k in range(36):                            # a short comet tail
                    j = head - k
                    if 0 <= j < L:
                        a = int(255 * (1 - k / 36) ** 1.6)
                        x, y = pts[j]
                        r = 2.6 * K * (1 - k / 60)
                        d.ellipse((x * K - r, y * K - r, x * K + r, y * K + r), fill=a)
            glow_a = core.filter(ImageFilter.GaussianBlur(4)).point(lambda v: min(255, int(v * 1.8)))
            glow = Image.new('RGBA', (W, H), GLOW[theme] + (0,)); glow.putalpha(glow_a)
            dot = Image.new('RGBA', (W, H), COLOURS[theme] + (0,)); dot.putalpha(core)
            frame = base.copy(); frame.alpha_composite(glow); frame.alpha_composite(dot)
            p = os.path.join(tmp, f'{f:03d}.png'); frame.save(p); files.append(p)
        webp = os.path.join(out_dir, 'system.webp')
        subprocess.run(['img2webp', '-loop', '0', '-kmin', str(FRAMES - 1), '-kmax', str(FRAMES),
                        '-lossy', '-q', '80', '-m', '6', '-d', str(MS), *files, '-o', webp],
                       check=True, capture_output=True)
    print(f'{theme}: {webp} {os.path.getsize(webp) // 1024} KB')
