#!/usr/bin/env python3
"""
Animated seahorse for the README hero: signals travel along the circuit lines
of the Tulvin seahorse, from its crown to its tail, the way activation spreads
through a network of linked memories.

Distance along the lines is measured once by a breadth-first walk over the
line pixels of seahorse-logo.png; each frame lights the pixels whose distance
sits near a pulse front. The loop is seamless: pulses are SPACING apart and
move SPACING per loop.

Usage: python3 seahorse_pulse.py <theme: dark|light> <height_px> <out_dir>
Writes <out_dir>/seahorse-<theme>-NNN.png (RGBA), FRAMES frames.
Needs Pillow and NumPy.
"""
import sys, os
from collections import deque
import numpy as np
from PIL import Image, ImageFilter

FRAMES, SPACING, SIGMA = 30, 620.0, 60.0
HERE = os.path.dirname(os.path.abspath(__file__))
THEMES = {
    #        base line RGB, base alpha, pulse RGB,      glow RGB,       glow strength
    'dark':  ((122, 166, 184), 0.58, (200, 246, 255), (85, 213, 236), 1.0),
    'light': ((26, 60, 74),    0.88, (0, 168, 210),   (0, 168, 210),  0.45),
}

def distances(mask):
    H, W = mask.shape
    dist = np.full((H, W), -1, int)
    for y0, x0 in zip(*np.nonzero(mask)):          # row-major: each component starts at its top
        if dist[y0, x0] >= 0:
            continue
        dist[y0, x0] = 0
        q = deque([(y0, x0)])
        while q:
            y, x = q.popleft()
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                yy, xx = y + dy, x + dx
                if 0 <= yy < H and 0 <= xx < W and mask[yy, xx] and dist[yy, xx] < 0:
                    dist[yy, xx] = dist[y, x] + 1
                    q.append((yy, xx))
    return dist

def frames(theme, height):
    """Yield the animation's frames as RGBA images, `height` px tall."""
    base_rgb, base_a, pulse_rgb, glow_rgb, glow_k = THEMES[theme]
    lg = Image.open(os.path.join(HERE, 'seahorse-logo.png')).convert('L')
    bb = lg.point(lambda v: 255 if v > 40 else 0).getbbox()
    pad = 40
    lg = lg.crop((bb[0] - pad, bb[1] - pad, bb[2] + pad, bb[3] + pad))
    A = np.asarray(lg, dtype=float) / 255
    dist = distances(A > 0.35).astype(float)
    for _ in range(3):                               # give anti-aliased edge pixels their neighbour's distance
        unset = dist < 0
        if not unset.any():
            break
        nb = np.max(np.stack([np.roll(dist, s, a) for s in (1, -1) for a in (0, 1)]), axis=0)
        dist[unset] = nb[unset]
    dist[dist < 0] = 0
    H, W = A.shape
    w = round(W * height / H)
    for f in range(FRAMES):
        off = SPACING * f / FRAMES
        ph = np.mod(dist - off, SPACING)
        d = np.minimum(ph, SPACING - ph)
        pulse = np.exp(-(d / SIGMA) ** 2) * A
        col = np.zeros((H, W, 3)); alpha = A * base_a
        col[:] = base_rgb
        col = col * (1 - pulse[..., None]) + np.array(pulse_rgb) * pulse[..., None]
        alpha = np.clip(alpha + pulse * (1 - base_a), 0, 1)
        img = Image.fromarray(np.dstack([col, alpha * 255]).astype(np.uint8), 'RGBA')
        glow_a = Image.fromarray((np.clip(pulse * glow_k, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(14))
        glow = Image.new('RGBA', (W, H), glow_rgb + (0,)); glow.putalpha(glow_a)
        yield Image.alpha_composite(glow, img).resize((w, height), Image.LANCZOS)

def main(theme, height, out):
    os.makedirs(out, exist_ok=True)
    for f, frame in enumerate(frames(theme, height)):
        frame.save(os.path.join(out, f'seahorse-{theme}-{f:03d}.png'))
    print(f'{FRAMES} frames → {out}')

if __name__ == '__main__':
    main(sys.argv[1], int(sys.argv[2]), sys.argv[3])
