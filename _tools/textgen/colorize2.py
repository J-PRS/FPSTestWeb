"""art-first colorize: hue-shifted shadow/mid/light LUT, zone materials, meaningful wear.
usage: python colorize2.py <mapsdir> <outpng> <variant>"""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage

MAPS = sys.argv[1].rstrip('/') + '/'
OUT = sys.argv[2]
VAR = sys.argv[3] if len(sys.argv) > 3 else 'a'
SIZE = 1024

def load(n, base=MAPS):
    return np.asarray(Image.open(base + n).convert('RGB')).astype(np.float32) / 255

sh = load('map_shading_pad.png').mean(-1)
P = load('map_pos.png')
cov = P.sum(-1) > 0.01
noise = load('map_noise_pad.png')
import os
wear = load('map_wearmask.png').mean(-1) if os.path.exists(MAPS + 'map_wearmask.png') else np.zeros_like(sh)

def lut_gradient(stops, x):
    """piecewise-linear color gradient: stops = [(pos, rgb), ...], x in 0..1 -> rgb image"""
    xs = np.array([s[0] for s in stops])
    cs = np.array([s[1] for s in stops])
    out = np.zeros((*x.shape, 3), dtype=np.float32)
    for c in range(3):
        out[..., c] = np.interp(x, xs, cs[:, c])
    return out

# ---- the core painter move: shadows are a DIFFERENT HUE, not darker same-hue.
# steel: deep indigo shadows -> cool steel mids -> warm cream lights
STEEL = [
    (0.00, (0.03, 0.03, 0.07)),   # crevice: near-black blue
    (0.25, (0.09, 0.11, 0.20)),   # shadow: saturated indigo
    (0.50, (0.28, 0.32, 0.42)),   # mid: cool steel blue
    (0.75, (0.55, 0.57, 0.60)),   # light: desaturating
    (0.92, ((0.82, 0.80, 0.72) if VAR not in ('c','d') else (0.78, 0.78, 0.72))),
    (1.00, ((1.00, 0.97, 0.88) if VAR not in ('c','d') else (0.92, 0.92, 0.86))),
]
# brass/bronze for pommel+accents
BRASS = [
    (0.00, (0.06, 0.03, 0.02)),
    (0.25, (0.20, 0.10, 0.05)),
    (0.50, (0.45, 0.28, 0.12)),
    (0.75, (0.72, 0.52, 0.28)),
    (0.92, (0.95, 0.80, 0.50)),
    (1.00, (1.00, 0.95, 0.70)),
]

x = np.clip(sh, 0, 1)
# highlight shoulder: compress top end so facing-the-light flats stay steel, cream reserved for edges
if VAR in ('c', 'd'):
    if VAR == 'c':
        x = np.where(x > 0.62, 0.62 + (x - 0.62) * 0.55, x)
    else:
        x = np.where(x > 0.70, 0.70 + (x - 0.70) * 0.70, x)
steel = lut_gradient(STEEL, x)
brass = lut_gradient(BRASS, x)

# real zone masks where present, else z-slice fallback
if os.path.exists(MAPS + 'map_zones.png'):
    zm = load('map_zones.png')
    pommel = np.clip(zm[..., 0] * 2.5 - 0.5, 0, 1)
    grip = np.clip(zm[..., 1] * 2.5 - 0.5, 0, 1)
    head = np.clip(zm[..., 2] * 2.5 - 0.5, 0, 1)
else:
    zz = P[..., 2]
    zvals = zz[cov]
    zlo, zhi = zvals.min(), zvals.max()
    zr = (zz - zlo) / max(zhi - zlo, 1e-6)
    pommel = np.clip((0.14 - zr) / 0.08, 0, 1)
    grip = ((zr > 0.1) & (zr < 0.4)).astype(np.float32)
    head = np.clip((zr - 0.80) / 0.10, 0, 1)

GRIPL = [
    (0.00, (0.02, 0.02, 0.03)),
    (0.25, (0.07, 0.06, 0.08)),
    (0.50, (0.16, 0.13, 0.13)),
    (0.75, (0.30, 0.25, 0.22)),
    (0.92, (0.48, 0.40, 0.33)),
    (1.00, (0.60, 0.52, 0.42)),
]
gripm = lut_gradient(GRIPL, x)
out = steel.copy()
m1 = np.clip(pommel, 0, 1); m2 = np.clip(grip, 0, 1) * (1 - m1)
m3 = np.clip(head, 0, 1) * (1 - m1) * (1 - m2)
mbase = np.clip(1 - m1 - m2 - m3, 0, 1)
out = (brass * m1[..., None] + gripm * m2[..., None] + steel * m3[..., None] + steel * mbase[..., None])

# saturation enforcement: painterly shadows never go gray - push chroma in darks
lum = out.mean(-1, keepdims=True)
chromaboost = (1.0 - np.clip(sh, 0, 1))[..., None] * 0.25 + 1.0
out = lum + (out - lum) * chromaboost

# grip wrap banding: rings across the grip zone, dark grooves + slight light ridges
if VAR in ('c', 'd'):
    zzn = P[..., 2]
    if VAR == 'c':
        rings = np.sin(zzn * 160.0)
    else:
        # diagonal wide leather wraps: few turns, slight diagonal skew
        rings = np.sin(zzn * 34.0 + P[..., 0] * 6.0)
    groove = np.clip(-rings, 0, 1) ** 1.5 * (0.35 if VAR == 'c' else 0.22)
    ridge = np.clip(rings, 0, 1) ** 2.0 * (0.12 if VAR == 'c' else 0.10)
    gm = np.clip(grip, 0, 1) * (1 - m1)
    out = out * (1 - (groove * gm)[..., None]) + (ridge * gm)[..., None] * 0.5
# edge wear: bare polished metal, warm bright - but sparse, only where wear mask strong
w = np.clip(wear, 0, 1) ** 2.0
wmetal = lut_gradient(STEEL, np.clip(x * 1.3 + 0.25, 0, 1))[..., :] * 1.15
out = out * (1 - w[..., None] * 0.85) + np.clip(wmetal, 0, 1) * (w[..., None] * 0.85)

# grain: VALUE-only, very subtle, and suppressed in shadow where detail dies
g = (noise[..., 2] - 0.5)
lgate = np.clip(sh * 1.6 - 0.25, 0.15, 1.0)
out = np.clip(out * (1.0 + g[..., None] * 0.10 * lgate[..., None]), 0, 1)

out[~cov] = 0
Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8)).save(OUT)
fl = out.mean(-1)[cov]
print('COLORIZE2', VAR, 'mean %.3f p5 %.3f p95 %.3f' % (fl.mean(), *np.percentile(fl, [5, 95])))
