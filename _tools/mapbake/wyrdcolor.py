# wyrdcolor.py - bake Wyrd's terrain albedo from PROCESS DATA, not rules.
#
# The procedural shader palettes color by category (height/slope bands,
# noise-dithered thresholds) which reads as paint blobs - every industry
# source (Gaea, UE auto-materials, LibreTerrain) colors by what the
# terrain's erosion processes DID:
#   * flow accumulation (D8 drainage routing) - valley sediment color
#     follows where water actually concentrates
#   * deposition (high flow x low slope) - sediment fans/fills
#   * curvature (multi-scale DoG) - convex ridges get exposed weathered
#     color, concavities accumulate soil/lush tones
#   * large-scale patch noise - regional variation so no two drainages
#     tint identically (uniform rules are the #1 procedural tell)
# Everything is computed on the torus (wrapped neighbors) so the albedo
# tiles seamlessly with the heightfield.
#
#   python _tools/mapbake/wyrdcolor.py maps/wyrd.bin maps/wyrd/albedo.webp [--hs=1.5] [--tile=1500] [--outres=1024]
#
# Also emits the close-range detail set beside the albedo (same masks drive
# both, so grain follows the same process logic as color):
#   maps/wyrd/mats.json    manifest the client's loadMats() reads
#   maps/wyrd/alphas.bin   grid^2 x count cell-major u8 layer weights
#   maps/wyrd/tile_*.png   256px luminance tiles (CC0 photos in textures/)
# The albedo is ~0.73m/texel - smooth at ski-boot range. The engine blends
# these tiles at ~1.5m repeat weighted by alphas.bin, faded past ~140m.

import sys
import os
import json
import zlib
import numpy as np
from PIL import Image

args = sys.argv[1:]
inp, outp = args[0], args[1]
opt = {}
for a in args[2:]:
    k, _, v = a.lstrip('-').partition('=')
    opt[k] = v
HS = float(opt.get('hs', 1.5))
TILE = float(opt.get('tile', 1500))
OUTRES = int(opt.get('outres', 2048))

raw = np.fromfile(inp, dtype=np.uint8)[8:]  # 8-byte bin header
N = int(round(np.sqrt(raw.size)))
h = raw.reshape(N, N).astype(np.float64) * (125.0 * HS / 255.0)  # meters
cell = TILE / N  # meters per cell


def roll_shift(a, dy, dx):
    return np.roll(np.roll(a, dy, axis=0), dx, axis=1)


# --- slope (torus gradient, degrees) ------------------------------------
gx = (roll_shift(h, 0, -1) - roll_shift(h, 0, 1)) / (2 * cell)
gz = (roll_shift(h, -1, 0) - roll_shift(h, 1, 0)) / (2 * cell)
slope = np.degrees(np.arctan(np.sqrt(gx * gx + gz * gz)))


# --- separable wrapping blur (binomial kernel, approximate gaussian) ----
def blur(a, radius):
    if radius < 1:
        return a.copy()
    k = max(1, int(radius))
    out = a.copy()
    for _ in range(k):
        out = (roll_shift(out, 0, 1) + 2 * out + roll_shift(out, 0, -1)) * 0.25
        out = (roll_shift(out, 1, 0) + 2 * out + roll_shift(out, -1, 0)) * 0.25
    return out


# --- curvature: difference-of-scales, positive = convex/exposed ---------
def curvature(scale):
    return (blur(h, max(1, scale // 2)) - blur(h, scale)) / max(1.0, scale * cell * 0.1)


curvFine = curvature(3)    # ~9m features - ridges vs gullies
curvBroad = curvature(12)  # ~35m - swell crests vs basin floors


def norm01(a, lo=2, hi=98):
    p_lo, p_hi = np.percentile(a, lo), np.percentile(a, hi)
    return np.clip((a - p_lo) / max(p_hi - p_lo, 1e-9), 0, 1)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / np.maximum(np.asarray(e1) - np.asarray(e0), 1e-9), 0, 1)
    return t * t * (3 - 2 * t)


# --- flow accumulation: D8 steepest descent, processed high-to-low ------
# descending-order processing is provably acyclic even on the torus.
flat = h.ravel()
rng = np.random.RandomState(7)
dither = rng.rand(N * N) * 1e-4  # break plateau ties
hsort = flat + dither
order = np.argsort(-hsort, kind='stable')
yy, xx = np.mgrid[0:N, 0:N]
yyc = yy.ravel()
xxc = xx.ravel()
bestdrop = np.full(N * N, -1e9)
besttarget = np.arange(N * N)
for dy in (-1, 0, 1):
    for dx in (-1, 0, 1):
        if dy == 0 and dx == 0:
            continue
        ny = (yyc + dy) % N
        nx = (xxc + dx) % N
        nh = flat[ny * N + nx]
        dist = cell * (1.41421356 if dy != 0 and dx != 0 else 1.0)
        drop = (flat - nh) / dist
        upd = (drop > 0) & (drop > bestdrop)
        bestdrop[upd] = drop[upd]
        besttarget[upd] = ny[upd] * N + nx[upd]
hasout = bestdrop > -1e8
acc = np.ones(N * N)
for i in order:
    if hasout[i]:
        acc[besttarget[i]] += acc[i]
acc2d = acc.reshape(N, N)
flowN = norm01(np.log1p(acc2d))  # log: flow is power-law distributed
# carve away the trivial 1-cell background: only meaningful drainage colors
flowMask = smoothstep(0.25, 0.75, flowN)

# --- deposition: sediment settles where water arrives but slope is low --
deposit = flowMask * (1 - smoothstep(8, 24, slope))
# fine concavity pockets (soil accumulation independent of routing)
concav = smoothstep(0.15, 0.75, norm01(-curvFine))


# --- tileable periodic noise for regional patchiness ---------------------
def pnoise(uu, vv, cells, seed):
    xi = np.floor(uu * cells).astype(int) % cells
    zi = np.floor(vv * cells).astype(int) % cells
    xf = uu * cells - np.floor(uu * cells)
    zf = vv * cells - np.floor(vv * cells)

    def lat(ix, iz):
        s = np.sin(ix * 127.1 + iz * 311.7 + seed * 19.3) * 43758.5453
        return s - np.floor(s)

    xfade = xf * xf * (3 - 2 * xf)
    zfade = zf * zf * (3 - 2 * zf)
    n00 = lat(xi, zi)
    n10 = lat((xi + 1) % cells, zi)
    n01 = lat(xi, (zi + 1) % cells)
    n11 = lat((xi + 1) % cells, (zi + 1) % cells)
    return (n00 * (1 - xfade) + n10 * xfade) * (1 - zfade) + (n01 * (1 - xfade) + n11 * xfade) * zfade


uu = (xx + 0.5) / N
vv = (yy + 0.5) / N
patch = pnoise(uu, vv, 6, 31) * 0.6 + pnoise(uu, vv, 14, 87) * 0.4   # 250m/107m regions
micro = pnoise(uu, vv, 32, 53) * 0.5 + pnoise(uu, vv, 64, 91) * 0.5  # 47m/23m mottle

hn = norm01(h)                                # relative elevation on this tile
expos = smoothstep(0.2, 0.8, norm01(curvBroad))    # broad convex exposure
ridgeExpos = smoothstep(0.25, 0.8, norm01(curvFine))  # fine ridge lines
steep = smoothstep(34, 48, slope)             # weathered cliff band


# --- photographic texture grain (CC0 Poly Haven samples) ---------------
# flat tints read synthetic no matter how good the masks are - real ground
# has photographic micro-structure. textures are mean-normalized luminance
# so they add grain without fighting the palette, tiled an INTEGER number
# of times across the output so the wrap seam holds.
def loadlum(path):
    im = np.asarray(Image.open(path).convert('RGB')).astype(np.float64) / 255.0
    lum = im @ np.array([0.299, 0.587, 0.114])
    return lum / lum.mean()

TEX_ROCK = loadlum('_scratch/wyrdtex/cliff_side.jpg')
TEX_GROUND = loadlum('_scratch/wyrdtex/aerial_ground_rock.jpg')
TEX_SAND = loadlum('_scratch/wyrdtex/aerial_sand.jpg')


def texsample(tex, uu, vv, repeats):
    H, W = tex.shape
    x = (uu * repeats % 1.0) * W
    y = (vv * repeats % 1.0) * H
    x0 = np.floor(x).astype(int) % W
    x1 = (x0 + 1) % W
    y0 = np.floor(y).astype(int) % H
    y1 = (y0 + 1) % H
    xf = x - np.floor(x)
    yf = y - np.floor(y)
    return (tex[y0, x0] * (1 - xf) + tex[y0, x1] * xf) * (1 - yf) + (tex[y1, x0] * (1 - xf) + tex[y1, x1] * xf) * yf

# --- composition: continuous weighted fields, NO binary zones -----------
# every threshold below is dithered by patch noise so boundaries never
# follow contours (the contour-band look is the classic amateur tell).
d = (patch - 0.5) * 0.3  # threshold perturbation

# alien violet ladder (sRGB 0..1), tuned from the reference art:
C_SEDIMENT = np.array([0.56, 0.46, 0.80])   # deep indigo-violet valley sediment
C_TURF = np.array([0.74, 0.60, 0.88])       # vivid violet mid dune
C_EXPOSED = np.array([0.94, 0.86, 0.97])    # pale lavender weathered crests
C_CLIFF = np.array([0.50, 0.40, 0.68])      # dark indigo steep rock
C_LICHEN = np.array([0.96, 0.90, 0.98])     # palest pink-lavender high flats
C_VEIN = np.array([0.46, 0.22, 0.58])       # magenta-violet flow-line accent
C_MOSS = np.array([0.34, 0.42, 0.58])       # teal-violet wettest accumulation

# base ladder: turf body, shifting toward sediment in lows / lichen in highs
lowmix = smoothstep(0.55 + d, 0.15 + d, hn)[..., None]
highmix = smoothstep(0.72 + d, 0.97 + d, hn)[..., None]
col = C_TURF * (1 - lowmix) + C_SEDIMENT * lowmix
col = col * (1 - highmix) + C_LICHEN * highmix

# exposed convex crests lighten toward weathered lavender
exw = (expos * 0.55 + ridgeExpos * 0.45) * (1 - deposit) * 0.55
col = col * (1 - exw[..., None]) + C_EXPOSED * exw[..., None]

# steep weathered rock darkens to indigo cliff
cw = steep * (0.25 + 0.4 * ridgeExpos) * 0.8
col = col * (1 - cw[..., None]) + C_CLIFF * cw[..., None]

# deposition: sediment color deepens slightly in valley fills
dw = np.clip(deposit + concav * 0.4, 0, 1) * 0.7
col = col * (1 - dw[..., None]) + (C_SEDIMENT * 0.9) * dw[..., None]

# wettest concentrated flow: teal-organic shift (sparse, strongest lines only)
mossw = smoothstep(0.55, 0.9, flowN * (1 - smoothstep(4, 16, slope)))[..., None] * 0.7
col = col * (1 - mossw) + C_MOSS * mossw

# magenta vein accents along the very strongest drainage threads
veinw = smoothstep(0.86, 0.97, flowN + (micro - 0.5) * 0.06)[..., None] * 0.55
col = col * (1 - veinw) + C_VEIN * veinw

# regional patch tint variation: hue wobble violet<->indigo, +-6% value
pv = (patch - 0.5)[..., None]
col *= (1 + pv * 0.12)
col[..., 0] *= (1 + pv[..., 0] * 0.06)  # red wobble
col[..., 2] *= (1 - pv[..., 0] * 0.05)  # blue counter-wobble

# micro mottling: +-7% luminance at ski-boot scale
col *= (0.89 + micro[..., None] * 0.22)



# --- cavity shading: the readability layer -------------------------------
# without it every slope is the same mid-violet and nothing reads. concave
# ground sinks toward deep indigo, convex crests lift toward pale pink.
cavBroad = norm01(curvBroad, 5, 95)
cavFine = norm01(curvFine, 5, 95)
cavity = cavBroad * 0.65 + cavFine * 0.35  # 0=deep concave, 1=sharp convex
C_CAVITY_LO = np.array([0.44, 0.36, 0.70])   # indigo sink
C_CAVITY_HI = np.array([0.97, 0.90, 0.97])   # pale pink crest lift
cavDark = np.clip(0.55 - cavity, 0, 1) * 1.0   # concave amount
cavLite = np.clip(cavity - 0.62, 0, 1) * 1.1   # convex amount
col = col * (1 - cavDark[..., None] * 0.35) + C_CAVITY_LO * (cavDark[..., None] * 0.35)
col = col * (1 - cavLite[..., None] * 0.45) + C_CAVITY_HI * (cavLite[..., None] * 0.45)

# --- slope-value zoning ----------------------------------------------------
# The readable read: flats go pale sand-white, channels take warm sand,
# steep ground goes near-black rock. Value separates by slope - the hue
# ladder alone never reads at distance. Thresholds jittered by patch
# noise so zone edges never follow contours.
C_FLATZ = np.array([0.96, 0.93, 0.98])
C_SANDZ = np.array([0.97, 0.94, 0.91])
C_ROCKZ = np.array([0.15, 0.12, 0.21])
gentle = 1 - smoothstep(10 + d, 30 + d, slope)
avail = 1 - steep
wSandZ = np.clip((deposit + flowMask * gentle) * avail, 0, 1) * 0.85
wFlatZ = np.clip(gentle * (1 - wSandZ) * avail, 0, 1) * 0.8
wRockZ = np.clip(steep * (0.5 + 0.5 * smoothstep(45, 65, slope)), 0, 1)
col = col * (1 - wFlatZ[..., None]) + C_FLATZ * wFlatZ[..., None]
col = col * (1 - wSandZ[..., None]) + C_SANDZ * wSandZ[..., None]
col = col * (1 - wRockZ[..., None]) + C_ROCKZ * wRockZ[..., None]

# photographic grain: blend the three samples by the same process weights,
# amplitude limited so grain serves the palette, not vice versa
gTurf = texsample(TEX_GROUND, uu, vv, 84) * 0.6 + texsample(TEX_GROUND, uu + 0.37, vv + 0.61, 210) * 0.4
gRock = texsample(TEX_ROCK, uu, vv, 48) * 0.6 + texsample(TEX_ROCK, uu + 0.53, vv + 0.29, 130) * 0.4
gSand = texsample(TEX_SAND, uu, vv, 64) * 0.6 + texsample(TEX_SAND, uu + 0.11, vv + 0.83, 170) * 0.4
wrock = np.clip(cw + exw * 0.5, 0, 1)
wsand = np.clip(dw + mossw[..., 0] * 0.5, 0, 1)
wturf = np.clip(1 - wrock - wsand, 0, 1)
wsum = np.maximum(wrock + wsand + wturf, 1e-6)
lum = (gRock * wrock + gSand * wsand + gTurf * wturf) / wsum
col *= (np.clip(lum, 0.55, 1.45) ** 0.65 * 0.95)[..., None]

# hue-safe soft clip: hard per-channel clipping shifts hue (blue clips
# first -> yellow-green cast); compress highlights proportionally instead
peak = col.max(axis=-1, keepdims=True)
over = np.maximum(peak - 0.92, 0)
scale = np.where(peak > 0.92, (0.92 + over * 0.35) / np.maximum(peak, 1e-6), 1.0)
col = np.clip(col * scale, 0, 1)

# --- close-range detail layer (mats.json + alphas.bin + tiles) -----------
# Layer weights come from the SAME process masks as the albedo: cliff_side
# grain on steep/exposed rock, sand grain on deposition + flow lines, soil
# grain everywhere else. Jittered by patch noise so weight edges never
# follow contours.
TEXDIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'textures')
SPLAT_GRID = 256
# Two stamps per material (a/b): the shader can only fetch ONE tile per
# layer, so a single photo repeats legibly every ~1.5m. Splitting each
# material's weight between two rotated/flipped variants of the same
# photo, driven by a ~60-120m patch mask, breaks the trackable repeat.
LAYERS = ['soil_a', 'soil_b', 'rock_a', 'rock_b', 'ash_a', 'ash_b']
LAYER_BASE = {n: n.rsplit('_', 1)[0] for n in LAYERS}

jita = (patch - 0.5) * 0.25
# flow threads are 1-2 cells wide and dilute to nothing at splat-grid
# downsample - widen ~3 cells so channels carry a real weight band
flowWide = smoothstep(0.15, 0.6, blur(flowN, 3))
wRock = np.clip(cw * 1.8 + exw * 0.4 + jita * 0.5, 0, 1)
wAsh = np.clip(deposit * 1.2 + flowWide * (1 - smoothstep(40, 55, slope)) * 0.85
               + mossw[..., 0] * 0.8 + jita * 0.5, 0, 1)
wSoil = np.clip(1 - wRock - wAsh + concav * 0.4 * (1 - wRock - wAsh).clip(0), 0, 1)
wsum = np.maximum(wSoil + wRock + wAsh, 1e-6)
wmats = {'soil': wSoil / wsum, 'rock': wRock / wsum, 'ash': wAsh / wsum}

# per-material patch masks (~125m + ~50m components) decide which stamp
# a region gets; different seeds keep the splits uncorrelated
wfields = []
for n in LAYERS:
    base = LAYER_BASE[n]
    variant = n.endswith('_b')
    seed = zlib.crc32(n.encode()) % 1000  # crc32: hash() is salted per process
    s = smoothstep(0.3, 0.7, pnoise(uu, vv, 12, seed) * 0.6 + pnoise(uu, vv, 30, seed + 77) * 0.4)
    wfields.append(wmats[base] * (s if variant else (1 - s)))


def loadtile(name):
    # luminance only - the shader divides by the tile's mean, so only
    # contrast survives; mean-normalize here for a stable baseline
    im = np.asarray(Image.open(os.path.join(TEXDIR, name)).convert('L')).astype(np.float64) / 255.0
    return im / im.mean()


def seamless(a, band=64):
    # offset-blend: edges crossfade into the opposite interior so the tile
    # wraps value-continuously (both edges sample the same rolled region)
    h, w = a.shape
    wy = np.ones(h); wy[:band] = np.linspace(0, 1, band); wy[-band:] = np.linspace(1, 0, band)
    wx = np.ones(w); wx[:band] = np.linspace(0, 1, band); wx[-band:] = np.linspace(1, 0, band)
    m = np.outer(wy, wx)
    a2 = np.roll(np.roll(a, h // 2, 0), w // 2, 1)
    return a * m + a2 * (1 - m)


def write_tile(name, lum):
    t = seamless(lum)
    t = 0.5 + (t - t.mean()) * 0.55   # mean 0.5, halved photo contrast
    img = Image.fromarray(np.clip(t * 255, 0, 255).astype(np.uint8), 'L').convert('RGB')
    img = img.resize((256, 256), Image.BILINEAR)
    img.save(os.path.join(os.path.dirname(outp), f'tile_{name}.png'))


TILE_SRC = {'soil': 'aerial_ground_rock.jpg', 'rock': 'cliff_side.jpg', 'ash': 'aerial_sand.jpg'}
for name in LAYERS:
    lum = loadtile(TILE_SRC[LAYER_BASE[name]])
    if name.endswith('_b'):
        # different stamp: transpose + rotate reads as a different patch
        # of the same material, not a mirrored copy the eye tracks
        lum = np.rot90(np.fliplr(lum))
    write_tile(name, lum)

alphas = np.zeros((SPLAT_GRID, SPLAT_GRID, len(LAYERS)), dtype=np.uint8)
for k, wf in enumerate(wfields):
    img = Image.fromarray(np.clip(wf * 255, 0, 255).astype(np.uint8), 'L')
    img = img.resize((SPLAT_GRID, SPLAT_GRID), Image.BILINEAR)
    alphas[..., k] = np.asarray(img)
# cell-major [cell*count + layer] - the order client loadMats() unpacks
alphas.tofile(os.path.join(os.path.dirname(outp), 'alphas.bin'))
with open(os.path.join(os.path.dirname(outp), 'mats.json'), 'w') as f:
    json.dump({'grid': SPLAT_GRID, 'count': len(LAYERS),
               'tiles': [f'tile_{n}.png' for n in LAYERS], 'alphas': 'alphas.bin',
               'tileMeters': TILE / SPLAT_GRID}, f, indent=2)
    f.write('\n')
print(f'  splat: {len(LAYERS)} layers, alphas {SPLAT_GRID}^2, tileMeters {TILE / SPLAT_GRID:.2f}')

# --- upsample to output res + fine detail noise --------------------------
img = Image.fromarray((col * 255).astype(np.uint8), 'RGB')
if OUTRES != N:
    img = img.resize((OUTRES, OUTRES), Image.BILINEAR)
arr = np.asarray(img).astype(np.float64) / 255.0
# fine mottle beyond heightfield resolution (pure albedo detail)
fx = (np.arange(OUTRES) + 0.5) / OUTRES
fuu, fvv = np.meshgrid(fx, fx)
fine = pnoise(fuu, fvv, 96, 17) * 0.5 + pnoise(fuu, fvv, 192, 41) * 0.5
arr *= (0.90 + fine[..., None] * 0.20)
arr = np.clip(arr, 0, 1)

os.makedirs(os.path.dirname(outp), exist_ok=True)
Image.fromarray((arr * 255).astype(np.uint8), 'RGB').save(outp, quality=88)
print(f'wyrdcolor: {inp} ({N}x{N}) -> {outp} ({OUTRES}x{OUTRES})')
print(f'  flow coverage (mask>0.5): {float((flowMask > 0.5).mean()) * 100:.1f}%  '
      f'deposit: {float((deposit > 0.3).mean()) * 100:.1f}%  '
      f'steep: {float((steep > 0.5).mean()) * 100:.1f}%')
