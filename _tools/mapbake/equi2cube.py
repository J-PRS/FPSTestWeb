# equi2cube.py - convert an equirectangular panorama into the six cube
# faces the map skybox loader expects (px/nx/py/ny/pz/nz.webp), using the
# OpenGL/three.js cubemap face axis table:
#   face   sc    tc    ma      dir = ma + sc*s + tc*t
#   +X    -Z    -Y    +X
#   -X    +Z    -Y    -X
#   +Y    +X    +Z    +Y
#   -Y    +X    -Z    -Y
#   +Z    +X    -Y    +Z
#   -Z    -X    -Y    -Z
# image row 0 is the top, so t runs +1 -> -1 top to bottom.
#
#   python equi2cube.py <pano.png> <outdir> [--res=1024]

import sys
import os
import numpy as np
from PIL import Image

args = sys.argv[1:]
inp, outdir = args[0], args[1]
RES = 1024
for a in args[2:]:
    k, _, v = a.lstrip('-').partition('=')
    if k == 'res':
        RES = int(v)

pano = np.asarray(Image.open(inp).convert('RGB')).astype(np.float64) / 255.0
H, W = pano.shape[:2]

# axis vectors as (x, y, z) rows; sc/tc/ma per the table above
FACES = {
    'px': ((0, 0, -1), (0, -1, 0), (1, 0, 0)),
    'nx': ((0, 0, 1), (0, -1, 0), (-1, 0, 0)),
    'py': ((1, 0, 0), (0, 0, 1), (0, 1, 0)),
    'ny': ((1, 0, 0), (0, 0, -1), (0, -1, 0)),
    'pz': ((1, 0, 0), (0, -1, 0), (0, 0, 1)),
    'nz': ((-1, 0, 0), (0, -1, 0), (0, 0, -1)),
}

os.makedirs(outdir, exist_ok=True)
lin = np.linspace(-1 + 1 / RES, 1 - 1 / RES, RES)  # pixel centers in [-1,1]
# cube image row 0 (top) is t=-1 in spec space: with tc=-Y on horizontal
# faces that puts +Y (up) at the top of the file, matching three.js examples
sgrid, tgrid = np.meshgrid(lin, lin)

ys, xs = np.mgrid[0:H, 0:W]


def bilinear(img, uu, vv):
    # uu, vv in [0,1]; u wraps horizontally, v clamps
    x = (uu * W) % W
    y = np.clip(vv * H, 0, H - 1.001)
    x0 = np.floor(x).astype(int) % W
    x1 = (x0 + 1) % W
    y0 = np.floor(y).astype(int)
    y1 = np.minimum(y0 + 1, H - 1)
    xf = (x - np.floor(x))[..., None]
    yf = (y - y0)[..., None]
    c00 = img[y0, x0]
    c01 = img[y0, x1]
    c10 = img[y1, x0]
    c11 = img[y1, x1]
    return (c00 * (1 - xf) + c01 * xf) * (1 - yf) + (c10 * (1 - xf) + c11 * xf) * yf


for name, (sc, tc, ma) in FACES.items():
    sc = np.array(sc, dtype=np.float64)
    tc = np.array(tc, dtype=np.float64)
    ma = np.array(ma, dtype=np.float64)
    d = ma[None, None, :] + sc[None, None, :] * sgrid[..., None] + tc[None, None, :] * tgrid[..., None]
    d /= np.linalg.norm(d, axis=-1, keepdims=True)
    dx, dy, dz = d[..., 0], d[..., 1], d[..., 2]
    uu = (np.arctan2(dz, dx) / (2 * np.pi)) + 0.5
    vv = 0.5 - np.arcsin(np.clip(dy, -1, 1)) / np.pi
    face = bilinear(pano, uu, vv)
    out = Image.fromarray((np.clip(face, 0, 1) * 255).astype(np.uint8), 'RGB')
    out.save(os.path.join(outdir, f'{name}.webp'), quality=90)
    print(f'{name}.webp written')
print('done', outdir, RES)
