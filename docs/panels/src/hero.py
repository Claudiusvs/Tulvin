#!/usr/bin/env python3
"""
Builds the README hero for both GitHub themes: the static type layer that
export.ts rendered (docs/assets[/dark]/hero.png, with the seahorse slot left
empty) plus the pulsing seahorse from seahorse_pulse.py.

Writes, per theme:
  hero.webp  the animation (img2webp, lossy, 120 ms a frame, endless loop)
  hero.png   frame 0, the still for readers who prefer reduced motion

Also composites a still seahorse (frame 0) into every other board that has
a seahorse slot: footer (both themes) and social-preview (GitHub's link
preview, dark only; upload it under Settings → General → Social preview).

Run after export.ts:  python3 docs/panels/src/hero.py
Needs Pillow, NumPy and img2webp (libwebp).
"""
import json, os, subprocess, tempfile
from PIL import Image
from seahorse_pulse import frames

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '../../..'))
box = json.load(open(os.path.join(HERE, 'hero.box.json')))
k = box['scale']

for theme, sub in (('light', ''), ('dark', 'dark')):
    out_dir = os.path.join(ROOT, 'docs/assets', sub)
    layer_path = os.path.join(out_dir, 'hero-type.png')
    if not os.path.exists(layer_path):
        os.replace(os.path.join(out_dir, 'hero.png'), layer_path)
    layer = Image.open(layer_path).convert('RGBA')
    x, y, h = round(box['x'] * k), round(box['y'] * k), round(box['h'] * k)
    with tempfile.TemporaryDirectory() as tmp:
        paths = []
        for i, sea in enumerate(frames(theme, h)):
            frame = layer.copy()
            frame.alpha_composite(sea, (x, y))
            p = os.path.join(tmp, f'{i:03d}.png'); frame.save(p); paths.append(p)
            if i == 0:
                frame.save(os.path.join(out_dir, 'hero.png'))
        webp = os.path.join(out_dir, 'hero.webp')
        subprocess.run(['img2webp', '-loop', '0', '-kmin', '29', '-kmax', '30', '-lossy', '-q', '68', '-m', '6', '-d', '120', *paths, '-o', webp],
                       check=True, capture_output=True)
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
