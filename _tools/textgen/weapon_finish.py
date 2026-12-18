"""per-weapon offline derivative maps: shading (v24/v25 compressed recipe), zones,
zone splits, wearmask. usage: python weapon_finish.py <mapsdir>"""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage

MAPS = sys.argv[1].rstrip('/') + '/'
SOFT = len(sys.argv) > 2 and sys.argv[2] == 'soft'  # big-flat weapons: gentler bands/blotch

LDIR = np.array([0.35, -0.55, 0.75])
W_LAMBERT = 0.30   # v24 compression: directional light quiet, AO/edges carry form
W_SWEEP = 0.30
W_TOP = 0.12
W_SPEC = 0.55
AO_FLOOR = 0.25
AO_POW = 1.2

P = np.asarray(Image.open(MAPS + 'map_pos.png').convert('RGB')).astype(np.float32)/255
cov = P.sum(-1) > 0.01
N = np.asarray(Image.open(MAPS + 'map_normal.png').convert('RGB')).astype(np.float32)/255 * 2 - 1
ao = np.asarray(Image.open(MAPS + 'map_ao.png').convert('RGB')).astype(np.float32)/255
n = np.asarray(Image.open(MAPS + 'map_noise.png').convert('RGB')).astype(np.float32)/255
n2 = np.asarray(Image.open(MAPS + 'map_noise2.png').convert('RGB')).astype(np.float32)/255
import os
if os.path.exists(MAPS + 'map_edgecore.npy'):
    edgecore = np.load(MAPS + 'map_edgecore.npy')
    Image.fromarray((edgecore*255).astype(np.uint8)).save(MAPS + 'map_edgecore.png')
else:
    edgecore = np.asarray(Image.open(MAPS + 'map_edgecore.png').convert('L')).astype(np.float32)/255

L = LDIR / np.linalg.norm(LDIR)
nl = N / np.maximum(np.linalg.norm(N, axis=-1, keepdims=True), 1e-6)
lam = 0.25 + 0.75 * np.clip((nl * L).sum(-1, keepdims=True) * 0.5 + 0.5, 0, 1) ** 2.6

sweep = ((P - 0.5) * L).sum(-1, keepdims=True)
smask = sweep[..., 0][cov]
sweep = (sweep - smask.min()) / max(smask.max() - smask.min(), 1e-6)
td = P[..., 2:3]

V = np.array([0.0, -0.85, 0.5]); V = V / np.linalg.norm(V)
H = (L + V) / np.linalg.norm(L + V)
spec = np.clip((nl * H).sum(-1, keepdims=True), 0, 1) ** 14

updown = nl[..., 2:3]
sky = 1.0 / (1.0 + np.exp(-updown * 9.0))
refl = 0.28 + 0.67 * sky
bounce = np.clip(-updown, 0, 1) ** 2.5 * 0.22
refl = refl + bounce
base = 0.5 * (1 - W_LAMBERT) + W_LAMBERT * lam
base = base * (0.75 + 0.25 * refl / 0.95)
base = base * ((1 - W_SWEEP) + W_SWEEP * (0.4 + 0.6 * sweep))
base = base * ((1 - W_TOP) + W_TOP * (0.55 + 0.45 * td))
aol = ao.mean(-1, keepdims=True)
base = base * (AO_FLOOR + (1 - AO_FLOOR) * np.power(np.clip(aol, 0, 1), AO_POW))
base = np.clip(base + W_SPEC * spec * 0.35, 0, 1)

nl_ = n.mean(-1, keepdims=True); n2l = n2.mean(-1, keepdims=True)
lamflat = np.clip(lam[..., 0] * 1.3 - 0.08, 0.25, 1)
base = base * (1.0 + ((nl_ - 0.73) * 0.3 + (n2l - n2l[cov].mean()) * 0.15) * lamflat[..., None])

# anti-mud color-block: broad soft value variation across flats (independent of light)
blotch = ndimage.uniform_filter(n[..., 0], size=27, mode='nearest')
blotch = (blotch - blotch[cov].mean()) / max(blotch[cov].std(), 1e-6)
base = base * (1.0 + np.clip(blotch, -2, 2)[..., None] * (0.07 if not SOFT else 0.04))

# scratches, light-gated
rng = np.random.default_rng(7)
scratch = np.zeros(base.shape[:2], dtype=np.float32)
Hh2, Ww2 = scratch.shape
ys, xs = np.nonzero(cov)
for _ in range(140):
    i = rng.integers(len(ys))
    x, y = float(xs[i]), float(ys[i])
    ang = rng.uniform(0, np.pi*2)
    ln = rng.uniform(8, 55)
    drift = rng.uniform(-0.06, 0.06)
    bright = rng.uniform(0.10, 0.30) * (1 if rng.random() < 0.7 else -0.6)
    steps = int(ln)
    for s in range(steps):
        ang += drift
        x += np.cos(ang); y += np.sin(ang)
        xi, yi = int(x), int(y)
        if xi < 0 or yi < 0 or xi >= Ww2 or yi >= Hh2 or not cov[yi, xi]:
            break
        fade = 1.0 - abs(s/steps - 0.5)*1.6
        scratch[yi, xi] = max(scratch[yi, xi], bright * fade)
lgate = np.clip(lam[..., 0] * 1.4 - 0.1, 0, 1)
base = np.clip(base + (scratch * lgate)[..., None], 0, 1)

# posterize
ch = base[..., 0]
sm = ndimage.uniform_filter(ch, size=3, mode='nearest')
NBANDS = 9.0 if not SOFT else 14.0
quant = np.floor(sm * NBANDS + 0.5) / NBANDS
mixq = 0.55 if not SOFT else 0.30
mixed = mixq * quant + (1 - mixq) * ch
base = np.repeat(mixed[..., None], 3, axis=2)

# percentile remap
l = base.mean(-1)
src_pts = np.percentile(l[cov], [0, 5, 50, 95, 100])
dst_pts = [0.0, 0.17, 0.63, 0.90, 1.0]
lin = l.reshape(-1)
remap = np.interp(lin, src_pts, dst_pts)
scale = (remap / np.maximum(lin, 1e-6)).reshape(l.shape[0], l.shape[1], 1)
out = np.clip(base * scale, 0, 1)
fl = out.mean(-1)[cov]
print('final shading: mean %.3f p5 %.3f p50 %.3f p95 %.3f' % (fl.mean(), *np.percentile(fl, [5, 50, 95])))

def dilate(arr, valid, rounds):
    r = arr.copy(); v = valid.copy()
    for _ in range(rounds):
        grown = ndimage.binary_dilation(v); fill = grown & ~v
        if not fill.any(): break
        for c in range(arr.shape[2]):
            smf = ndimage.uniform_filter(r[..., c] * v, size=3, mode='nearest')
            cnt = ndimage.uniform_filter(v.astype(np.float32), size=3, mode='nearest')
            r[..., c] = np.where(fill, smf / np.maximum(cnt, 1e-6), r[..., c])
        v = grown
    return r

pad = dilate(out, cov, 16)
Image.fromarray((pad * 255).astype(np.uint8)).save(MAPS + 'map_shading_pad.png')
npad = dilate(n, cov, 16)
Image.fromarray((npad * 255).astype(np.uint8)).save(MAPS + 'map_noise_pad.png')

# zones from position z: pommel bottom 10%, head top 22% (generated coords 0-1)
zz = P[..., 2]
zvals = zz[cov]
zlo, zhi = zvals.min(), zvals.max()
zr = (zz - zlo) / max(zhi - zlo, 1e-6)
pommel = ((zr < 0.10) & cov).astype(np.float32)
head = ((zr > 0.78) & cov).astype(np.float32)
zones = np.zeros((*zz.shape, 3), dtype=np.float32)
zones[..., 0] = pommel
zones[..., 2] = head
zones[..., 1] = (cov & (pommel < 0.5) & (head < 0.5)).astype(np.float32)
Image.fromarray((zones * 255).astype(np.uint8)).save(MAPS + 'map_zones.png')
zp = dilate(np.repeat(pommel[..., None], 3, axis=2), cov, 8)
Image.fromarray((zp * 255).astype(np.uint8)).save(MAPS + 'map_zone_pommel.png')
zh = dilate(np.repeat(head[..., None], 3, axis=2), cov, 8)
Image.fromarray((zh * 255).astype(np.uint8)).save(MAPS + 'map_zone_head.png')

# wearmask: edgecore broken by noise gaps, dying in crevices
gap = (n[..., 1] > 0.45).astype(np.float32)  # mid-scale noise hard gaps
gap = ndimage.uniform_filter(gap, size=3)
aogate = 0.25 + 0.75 * np.clip(ao.mean(-1), 0, 1) ** 0.7
# density-adaptive: where edges are packed tight (stud fields), wear lines merge into noise -
# fade the mask there and let AO/form carry those areas instead
edgedens = ndimage.uniform_filter(edgecore * cov, size=25, mode='nearest')
densfade = np.clip(1.6 - edgedens * 4.0, 0.15, 1.0)
# light-gated wear: bare metal glints only where lit
wgate = np.clip(lam[..., 0] * 1.5 - 0.15, 0.2, 1.0)
wear = np.clip(edgecore, 0, 1) * gap * aogate * densfade * wgate
wear3 = dilate(np.repeat(wear[..., None], 3, axis=2), cov, 6)
Image.fromarray((np.clip(wear3, 0, 1) * 255).astype(np.uint8)).save(MAPS + 'map_wearmask.png')
print('FINISH DONE')
