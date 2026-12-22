#!/usr/bin/env python3
"""Builds the Android launcher icons and splash screens from
assets/frontier-mark.svg (the same mark as the web app and the extension).
Needs rsvg-convert and Pillow. Run from anywhere:  python3 mobile/icons/make-icons.py
"""
import os, re, subprocess, io
from PIL import Image, ImageDraw, ImageFilter, ImageChops

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..'))
RES = os.path.join(ROOT, 'mobile', 'android', 'app', 'src', 'main', 'res')
src = open(os.path.join(ROOT, 'assets', 'frontier-mark.svg')).read()
defs = re.search(r'<defs>.*?</defs>', src, re.S).group(0)
mark = re.search(r'<g transform=.*?</g>', src, re.S).group(0)

def svg(view, body, w, h):
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="%s">%s%s</svg>'
            % (w, h, view, defs, body))

def render(svgtext):
    png = subprocess.run(['rsvg-convert', '-f', 'png'], input=svgtext.encode(), capture_output=True, check=True).stdout
    return Image.open(io.BytesIO(png)).convert('RGBA')

# where the mark sits inside the 256 box
probe = render(svg('0 0 256 256', mark, 256, 256))
x0, y0, x1, y1 = probe.getchannel('A').getbbox()
mh = y1 - y0
# Optical centre: the mark's weight sits left of its box (the stroke is
# thicker on the left), so box-centring made it look off to one side.
# Halfway between the box centre and the centre of mass reads as centred.
A = probe.getchannel('A'); W, H = A.size; tot = sx = sy = 0
for (yy, row) in enumerate([[A.getpixel((x, y)) for x in range(W)] for y in range(H)]):
    for xx, v in enumerate(row):
        if v: tot += v; sx += v * xx; sy += v * yy
cx = ((x0 + x1) / 2 + sx / tot) / 2
cy = ((y0 + y1) / 2 + sy / tot) / 2

def view_for(frac, w=1, h=1):
    """viewBox centred on the mark so the mark is `frac` of the height"""
    vh = mh / frac; vw = vh * w / h
    return '%.3f %.3f %.3f %.3f' % (cx - vw / 2, cy - vh / 2, vw, vh)

def glow(size, frac, strength=0.85):
    # a soft blurred copy of the mark behind it, so it sits in its own light
    g = render(svg(view_for(frac), mark, size, size))
    a = g.getchannel('A').filter(ImageFilter.GaussianBlur(size * 0.09))
    a = a.point(lambda v: int(min(255, v * 4.5 * strength)))
    g = g.filter(ImageFilter.GaussianBlur(size * 0.07)); g.putalpha(a)
    return g

def background(size, frac):
    vh = mh / frac
    v = view_for(frac)
    vx, vy, vw, vhh = map(float, v.split())
    body = ('<rect x="%.3f" y="%.3f" width="%.3f" height="%.3f" fill="url(#bg)"/>' % (vx, vy, vw, vhh)
            + '<circle cx="%.2f" cy="%.2f" r="%.2f" fill="url(#halo)"/>' % (cx, cy, vh * 0.48))
    return Image.alpha_composite(render(svg(v, body, size, size)), glow(size, frac))

def full(size, frac):
    bg = background(size, frac)
    fg = render(svg(view_for(frac), mark, size, size))
    return Image.alpha_composite(bg, fg)

def save(img, *path):
    p = os.path.join(RES, *path); img.save(p); print(p.replace(ROOT + '/', ''), img.size)

DENS = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}
for d, k in DENS.items():
    fs = round(108 * k)                       # adaptive layers: 108 dp, safe zone 66 dp
    save(render(svg(view_for(0.50), mark, fs, fs)), 'mipmap-' + d, 'ic_launcher_foreground.png')
    save(background(fs, 0.50), 'mipmap-' + d, 'ic_launcher_background.png')
    ls = round(48 * k)                        # legacy icons (Android 7 and older)
    sq = full(ls, 0.62)
    save(sq, 'mipmap-' + d, 'ic_launcher.png')
    m = Image.new('L', (ls * 4, ls * 4), 0); ImageDraw.Draw(m).ellipse((0, 0, ls * 4 - 1, ls * 4 - 1), fill=255)
    rnd = sq.copy(); rnd.putalpha(m.resize((ls, ls), Image.LANCZOS))
    save(rnd, 'mipmap-' + d, 'ic_launcher_round.png')

# splash screens: dark background, mark at a fixed share of the short side
for d in sorted(os.listdir(RES)):
    p = os.path.join(RES, d, 'splash.png')
    if not os.path.exists(p): continue
    w, h = Image.open(p).size
    s = min(w, h)
    vh = mh / 0.28 * (h / s); vw = vh * w / h
    v = '%.3f %.3f %.3f %.3f' % (cx - vw / 2, cy - vh / 2, vw, vh)
    body = ('<rect x="%.3f" y="%.3f" width="%.3f" height="%.3f" fill="url(#bg)"/>' % (cx - vw / 2, cy - vh / 2, vw, vh)
            + '<circle cx="%.2f" cy="%.2f" r="%.2f" fill="url(#halo)"/>' % (cx, cy, mh * 1.1) + mark)
    save(render(svg(v, body, w, h)), d, 'splash.png')
