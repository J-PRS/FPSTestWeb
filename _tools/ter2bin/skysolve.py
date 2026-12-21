"""Cube face orientation solver for t2-ported skies.

Usage: python _tools/ter2bin/skysolve.py <mapkey> [--write]
Measures edge-continuity seam cost across cube adjacency, optionally
rewrites the faces in solved orientation. Validated on ramparts
(5.5 -> 1.4, seam visibly gone) and the 13-map shared day pack (8.9 -> 0.7).
"""
# Cube face orientation solver for t2-ported skies. The porter guesses
# (f r b l t d + one px-flip heuristic); wrong rotations are invisible on
# noisy day skies but put black horizon bands into the upper sky on dark
# maps. Correct assembly = the one where shared edges are continuous.
#
# Search space per face: 4 rotations x 2 flips = 8 orientations. Faces are
# solved greedily against already-fixed neighbors in adjacency order.
# Metric: median absolute diff along the shared edge (robust to stars/noise).
import os, sys, json
import numpy as np
from PIL import Image

def load(d):
    return {f: np.array(Image.open(os.path.join(d, f + '.webp')).convert('RGB'), dtype=np.int16) for f in ['px','nx','py','ny','pz','nz']}

def orient(a, k, flip):
    if flip: a = a[::-1, :]  # vertical flip
    return np.rot90(a, k)

def edge(a, e):
    return {'t': a[0, :, :], 'b': a[-1, :, :], 'l': a[:, 0, :], 'r': a[:, -1, :]}[e]

# three.js cubemap adjacency with correct edge pairing and reversal.
# convention: looking outward from cube center, py=+Y up.
# each entry: faceA edgeA - faceB edgeB reversed?
ADJ = [
    ('nz','t','py','b',False), ('nz','b','ny','t',False), ('nz','l','nx','r',False), ('nz','r','px','l',False),
    ('pz','t','py','t',False), ('pz','b','ny','b',False), ('pz','l','px','r',False), ('pz','r','nx','l',False),
    ('px','t','py','r',False), ('nx','t','py','l',False), ('px','b','ny','r',False), ('nx','b','ny','l',False),
]

def seam_cost(faces):
    tot, n = 0.0, 0
    for fa, ea, fb, eb, rev in ADJ:
        x = edge(faces[fa], ea).astype(np.int32)
        y = edge(faces[fb], eb).astype(np.int32)
        if rev: y = y[::-1]
        # edges are rows of pixels Nx3 - compare along length
        d = np.abs(x - y).mean(axis=1)
        tot += float(np.median(d)); n += 1
    return tot / max(n, 1)

def solve(d):
    faces = load(d)
    best = None
    # fix nz as anchor, search others greedily in order of adjacency impact
    order = ['px', 'nx', 'pz', 'py', 'ny']
    cur = {f: faces[f].copy() for f in faces}
    total_improve = 0
    for target in order:
        base_cost = seam_cost(cur)
        bestk, bestf, bestc = 0, False, base_cost
        for k in range(4):
            for fl in (False, True):
                cand = dict(cur)
                cand[target] = orient(faces[target], k, fl)
                c = seam_cost(cand)
                if c < bestc - 0.5:
                    bestc, bestk, bestf = c, k, fl
        cur[target] = orient(faces[target], bestk, bestf)
        total_improve += base_cost - bestc
    return cur, total_improve


if __name__ == '__main__':
    name = sys.argv[1]
    write = '--write' in sys.argv
    d = 'C:/TEMP/_WEB/FPSWebTest/maps/t2/' + name + '/sky'
    faces = load(d)
    before = seam_cost(faces)
    cur, _ = solve(d)
    after = seam_cost(cur)
    print(f'{name}: seam {before:.1f} -> {after:.1f}')
    if write and after < before - 0.5:
        import os
        from PIL import Image
        bak = d + '_orig'
        if not os.path.exists(bak):
            os.makedirs(bak)
            for f in ['px','nx','py','ny','pz','nz']:
                Image.open(os.path.join(d, f+'.webp')).save(os.path.join(bak, f+'.webp'))
        for f in ['px','nx','py','ny','pz','nz']:
            Image.fromarray(cur[f].astype(np.uint8)).save(os.path.join(d, f+'.webp'), quality=92)
        print('written (originals backed up to sky_orig/)')
