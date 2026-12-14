#!/usr/bin/env python3
"""
Builds the README hero for both GitHub themes: the static type layer that
export.ts rendered (docs/assets[/dark]/hero.png, with the seahorse slot left
empty) plus the pulsing seahorse from seahorse_pulse.py.

Writes, per theme:
  hero.webp  the animation (lossy, 60 ms a frame, endless loop)
  hero.png   frame 0, the still for readers who prefer reduced motion

Also composites a still seahorse (frame 0) into every other board that has
a seahorse slot: footer (both themes) and social-preview (GitHub's link
preview, dark only; upload it under Settings → General → Social preview).

Run after export.ts:  python3 docs/panels/src/hero.py
Needs Pillow (with WebP) and NumPy.
"""
import json, os
from PIL import Image
from seahorse_pulse import frames

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '../../..'))
box = json.load(open(os.path.join(HERE, 'hero.box.json')))
k = box['scale']
OUT_W = round(box['width'] * 2)  # twice the width the README shows it at; more only adds file size

for theme, sub in (('light', ''), ('dark', 'dark')):
    out_dir = os.path.join(ROOT, 'docs/assets', sub)
    layer_path = os.path.join(out_dir, 'hero-type.png')
    layer = Image.open(layer_path).convert('RGBA')
    x, y, h = round(box['x'] * k), round(box['y'] * k), round(box['h'] * k)
    shots = []
    for sea in frames(theme, h):
        frame = layer.copy()
        frame.alpha_composite(sea, (x, y))
        shots.append(frame.resize((OUT_W, round(frame.height * OUT_W / frame.width)), Image.LANCZOS))
    shots[0].save(os.path.join(out_dir, 'hero.png'))
    webp = os.path.join(out_dir, 'hero.webp')
    # most of the weight is the glow's transparency, so alpha_quality sets the size; below ~75 it shows rings
    shots[0].save(webp, save_all=True, append_images=shots[1:], duration=60, loop=0,
                  quality=60, alpha_quality=75, method=6, kmin=59, kmax=60)
    print(f'{theme}: {webp} {os.path.getsize(webp) // 1024} KB')

def still(board, themes):
    b = json.load(open(os.path.join(HERE, f'{board}.box.json')))
    s = b['scale']
    for theme, sub in themes:
        out_dir = os.path.join(ROOT, 'docs/assets', sub)
        path = os.path.join(out_dir, f'{board}.png')
        img = Image.open(path).convert('RGBA')
        sea = next(frames(theme, round(b['h'] * s)))
        img.alpha_composite(sea, (round(b['x'] * s), round(b['y'] * s)))
        img.save(path)
        print(f'{theme}: {path}')

still('footer', (('light', ''), ('dark', 'dark')))
still('social-preview', (('dark', ''),))
dark_copy = os.path.join(ROOT, 'docs/assets/dark/social-preview.png')
if os.path.exists(dark_copy):
    os.remove(dark_copy)
