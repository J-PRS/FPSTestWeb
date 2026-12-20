# genwyrdsky.py - bake Wyrd's skybox: eerie alien dawn, equirectangular,
# then cube faces via equi2cube.py. Fully procedural, deterministic,
# no baked-in terrain - the horizon is clean sky so OUR terrain owns
# the silhouettes.
#
# Vocabulary from the reference art:
#   * deep indigo-violet zenith falling to a pale teal-violet mid band
#   * warm amber-peach dawn glow around the sun azimuth only
#   * thin wispy cirrus, stretched horizontal, catching pink-orange light
#   * two small moons (one crescent, one gibbous) high in the sky
#   * sparse faint stars near zenith
#
#   python _tools/mapbake/genwyrdsky.py _scratch/wyrdsky_pano.png [--seed=5] [--res=2048]
#   python _tools/mapbake/equi2cube.py _scratch/wyrdsky_pano.png maps/wyrd/sky --res=1024

import sys
import numpy as np
from PIL import Image

args = sys.argv[1:]
outp = args[0] if args else '_scratch/wyrdsky_pano.png'
opt = {}
for a in args[1:]:
    k, _, v = a.lstrip('-').partition('=')
    opt[k] = v
SEED = int(opt.get('seed', 5))
W = int(opt.get('res', 2048))
H = W // 2

rng = np.random.RandomState(SEED)

# uu in [0,1) longitude, vv in [0,1) latitude (0=zenith in equirect top)
xs = (np.arange(W) + 0.5) / W
ys = (np.arange(H) + 0.5) / H
uu, vv = np.meshgrid(xs, ys)
# elevation: 1 at zenith (top), 0 at horizon (middle), -1 nadir (bottom)
elev = 1.0 - 2.0 * vv
# sun azimuth: pick a spot, dawn glow center
sun_az = 0.35
sun_elev = 0.06  # just above horizon
azdiff = np.abs((uu - sun_az + 0.5) % 1.0 - 0.5) * 2 * np.pi  # radians around
cosun = np.cos(azdiff)

# --- base sky gradient ---------------------------------------------------
# zenith deep indigo-violet -> mid blue-violet -> pale horizon haze
def lerp3(c1, c2, t):
    return c1[None, None, :] * (1 - t[..., None]) + c2[None, None, :] * t[..., None]

C_ZENITH = np.array([0.56, 0.60, 0.86])
C_MID = np.array([0.86, 0.78, 0.90])
C_HAZE = np.array([1.00, 0.84, 0.76])
C_BELOW = np.array([0.80, 0.72, 0.82])  # below horizon (mostly hidden)

t1 = np.clip(1.0 - elev, 0, 1) ** 0.55  # zenith->haze param over upper dome
sky = lerp3(C_ZENITH, C_MID, np.clip(t1 * 1.6, 0, 1))
hazeW = np.clip(1.0 - np.abs(elev) / 0.28, 0, 1) ** 1.6
sky = sky * (1 - hazeW[..., None]) + C_HAZE[None, None, :] * hazeW[..., None]
below = np.clip(-elev / 0.25, 0, 1)
sky = sky * (1 - below[..., None]) + C_BELOW[None, None, :] * below[..., None]

# --- dawn glow around the sun azimuth -------------------------------------
glow = np.clip(cosun, 0, 1) ** 3.0 * np.clip(1.0 - np.abs(elev - sun_elev) / 0.45, 0, 1) ** 1.5
C_GLOW = np.array([1.00, 0.74, 0.50])
sky += C_GLOW[None, None, :] * (glow[..., None] * 0.55)
# tight bright core near the sun itself
sunD2 = (azdiff / 0.12) ** 2 + ((elev - sun_elev) / 0.08) ** 2
core = np.exp(-sunD2)
sky += np.array([1.0, 0.75, 0.45])[None, None, :] * core[..., None] * 0.9

# --- wispy cirrus: horizontally stretched noise, lit by the dawn ---------
def noise2d(uu, vv, cellsx, cellsy, seed):
    xi = np.floor(uu * cellsx).astype(int) % cellsx
    zi = np.floor(vv * cellsy).astype(int) % cellsy
    xf = uu * cellsx - np.floor(uu * cellsx)
    zf = vv * cellsy - np.floor(vv * cellsy)

    def lat(ix, iz):
        s = np.sin(ix * 127.1 + iz * 311.7 + seed * 19.3) * 43758.5453
        return s - np.floor(s)

    xf = xf * xf * (3 - 2 * xf)
    zf = zf * zf * (3 - 2 * zf)
    n00 = lat(xi, zi)
    n10 = lat((xi + 1) % cellsx, zi)
    n01 = lat(xi, (zi + 1) % cellsy)
    n11 = lat((xi + 1) % cellsx, (zi + 1) % cellsy)
    return (n00 * (1 - xf) + n10 * xf) * (1 - zf) + (n01 * (1 - xf) + n11 * xf) * zf

# stretched 6:1 horizontal, only in a band above the horizon
cl = noise2d(uu, vv * 6, 24, 48, SEED + 1) * 0.55 + noise2d(uu, vv * 6, 48, 96, SEED + 2) * 0.45
cloudband = np.clip(1.0 - np.abs(elev - 0.22) / 0.22, 0, 1) ** 2
cl = np.clip((cl - 0.52) * 3.0, 0, 1) * cloudband
# wisps catch warm light near sun azimuth, cool pink elsewhere
warm = np.clip(cosun, 0, 1) ** 2
C_CLOUD_WARM = np.array([0.95, 0.55, 0.35])
C_CLOUD_COOL = np.array([0.62, 0.42, 0.58])
ccol = C_CLOUD_COOL[None, None, :] * (1 - warm[..., None]) + C_CLOUD_WARM[None, None, :] * warm[..., None]
sky = sky * (1 - cl[..., None] * 0.0) + ccol * (cl[..., None] * 0.0)

# --- stars: sparse, near zenith, fade toward horizon ----------------------
star = noise2d(uu, vv, 512, 256, SEED + 3)
starmask = (star > 0.997).astype(float) * np.clip(elev * 1.8 - 0.2, 0, 1) * 0.15
sky += starmask[..., None] * 0.7

# --- two moons -------------------------------------------------------------
def moon(cx, cy, r, phase, bright):
    # cx, cy in uu/vv units; circular in angular terms (correct aspect)
    dx = (uu - cx) * 2.0  # aspect correction (equirect 2:1)
    dy = vv - cy
    dd = np.sqrt(dx * dx + dy * dy)
    disc = np.clip(1 - (dd - r) * 400, 0, 1)
    # phase: shadow terminator offset
    shadow = np.clip((dx + r * phase) / (r * 0.9), 0, 1)
    lit = disc * shadow
    return lit * bright

m1 = moon(0.72, 0.16, 0.018, 0.4, 0.85)   # high crescent
m2 = moon(0.15, 0.24, 0.011, 0.9, 0.6)    # smaller near-gibbous
sky += (m1 + m2)[..., None] * np.array([0.9, 0.88, 0.85])[None, None, :]

sky = np.clip(sky, 0, 1)
Image.fromarray((sky * 255).astype(np.uint8), 'RGB').save(outp)
print(f'wyrd sky pano: {outp} {W}x{H} seed={SEED}')
