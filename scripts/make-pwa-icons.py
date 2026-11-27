#!/usr/bin/env python3
"""Generates the PWA icons in owner-web/public from crawlup-logo.png. Run by hand when the logo changes.

  python3 scripts/make-pwa-icons.py

Needs Pillow. The icons are committed, so a normal build does not run this.
  pwa-192x192.png, pwa-512x512.png   purpose "any": white rounded square with the logo
  pwa-maskable-512x512.png           purpose "maskable": full bleed white, logo inside the 80 percent safe circle
  apple-touch-icon.png               180x180, full bleed white (iOS rounds the corners itself)
"""
import math
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(ROOT, 'owner-web', 'public')
SRC = os.path.join(PUBLIC, 'crawlup-logo.png')
SUPER = 4  # draw large, then shrink for smooth edges


def load_logo():
    logo = Image.open(SRC).convert('RGBA')
    box = logo.getchannel('A').point(lambda a: 255 if a > 8 else 0).getbbox()
    return logo.crop(box) if box else logo


def place(canvas, logo, max_w, max_h):
    scale = min(max_w / logo.width, max_h / logo.height)
    size = (max(1, round(logo.width * scale)), max(1, round(logo.height * scale)))
    resized = logo.resize(size, Image.LANCZOS)
    canvas.alpha_composite(resized, ((canvas.width - size[0]) // 2, (canvas.height - size[1]) // 2))


def rounded_square(size, radius_ratio, logo, logo_ratio):
    big = size * SUPER
    canvas = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    ImageDraw.Draw(canvas).rounded_rectangle((0, 0, big - 1, big - 1), radius=int(big * radius_ratio), fill=(255, 255, 255, 255))
    place(canvas, logo, big * logo_ratio, big * logo_ratio)
    return canvas.resize((size, size), Image.LANCZOS)


def full_bleed(size, logo, max_diagonal_ratio=None, side_ratio=None):
    big = size * SUPER
    canvas = Image.new('RGBA', (big, big), (255, 255, 255, 255))
    if max_diagonal_ratio is not None:
        # The logo box must sit inside a circle of this diameter (the maskable safe zone is 80 percent of the icon).
        diameter = big * max_diagonal_ratio
        scale = diameter / math.hypot(logo.width, logo.height)
        place(canvas, logo, logo.width * scale, logo.height * scale)
    else:
        place(canvas, logo, big * side_ratio, big * side_ratio)
    return canvas.resize((size, size), Image.LANCZOS)


def save(img, name):
    path = os.path.join(PUBLIC, name)
    img.convert('RGBA').save(path, optimize=True)
    print(f'{name} {img.size[0]}x{img.size[1]} {os.path.getsize(path)} bytes')


logo = load_logo()
any512 = rounded_square(512, 0.22, logo, 0.74)
save(any512, 'pwa-512x512.png')
save(any512.resize((192, 192), Image.LANCZOS), 'pwa-192x192.png')
save(full_bleed(512, logo, max_diagonal_ratio=0.74), 'pwa-maskable-512x512.png')
save(full_bleed(180, logo, side_ratio=0.74), 'apple-touch-icon.png')
