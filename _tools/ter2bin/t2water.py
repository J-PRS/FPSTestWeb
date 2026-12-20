"""Extract T2 WaterBlocks into our sea-level WaterSpec approximation.
Our water model is one global level; T2 has positioned slabs. Take the
largest-area block, surface height = pos.w + scale.w/2 transformed like
any other position. liquidType drives the tint palette."""
import zipfile, re, json, os, sys
import numpy as np
from pathlib import Path

BASE = Path(r'D:\[Games]\Tribes2\GameData\base')
T2_TILE = 2048.0

def vl2s():
    globs = sorted(BASE.glob('*.vl2'))
    zmp = BASE / 'z_mappacks'
    if zmp.exists(): globs += sorted(zmp.glob('*.vl2'))
    return globs

def find_mis(name):
    key = f'missions/{name}.mis'.lower()
    for vl2 in vl2s():
        try: z = zipfile.ZipFile(vl2)
        except Exception: continue
        for n in z.namelist():
            if n.lower() == key:
                return z.read(n).decode('latin1', errors='replace')
    return None

def find_ter_lo(name):
    key = f'terrains/{name}.ter'.lower()
    for vl2 in vl2s():
        try: z = zipfile.ZipFile(vl2)
        except Exception: continue
        for n in z.namelist():
            if n.lower() == key:
                hm = np.frombuffer(z.read(n), '<u2', 256*256, 1) / 32.0
                return float(hm.min()), float(hm.max())
    return None, None

PALETTES = {
    'lava':       {'color': [0.9, 0.25, 0.05], 'deep': [0.5, 0.05, 0.0]},
    'riverwater': {'color': [0.15, 0.35, 0.45], 'deep': [0.02, 0.1, 0.2]},
    'water':      {'color': [0.15, 0.35, 0.45], 'deep': [0.02, 0.1, 0.2]},
    'seawater':   {'color': [0.1, 0.3, 0.4], 'deep': [0.02, 0.08, 0.18]},
    'acid':       {'color': [0.3, 0.7, 0.1], 'deep': [0.1, 0.35, 0.0]},
    'slime':      {'color': [0.3, 0.7, 0.1], 'deep': [0.1, 0.35, 0.0]},
}

def palette(ltype):
    lt = (ltype or 'water').lower()
    for k, v in PALETTES.items():
        if k in lt: return v
    return PALETTES['water']

def extract(name):
    spec_p = rf'C:\TEMP\_WEB\FPSWebTest\maps\{name}.json'
    if not os.path.exists(spec_p): return 'no spec'
    spec = json.load(open(spec_p))
    mis = find_mis(name)
    if not mis: return 'no mis'
    blocks = []
    for m in re.finditer(r'new WaterBlock\([^)]*\)\s*\{(.*?)\};', mis, re.S):
        body = m.group(1)
        pos = re.search(r'position\s*=\s*"([^"]+)"', body)
        scale = re.search(r'scale\s*=\s*"([^"]+)"', body)
        lt = re.search(r'liquidType\s*=\s*"([^"]+)"', body)
        if not pos or not scale: continue
        u, v, w = [float(x) for x in pos.group(1).split()]
        su, sv, sw = [float(x) for x in scale.group(1).split()]
        blocks.append({'u': u, 'v': v, 'w': w, 'su': su, 'sv': sv, 'sw': sw, 'lt': lt.group(1) if lt else 'water', 'area': su * sv})
    if not blocks: return 'no waterblocks'
    big = max(blocks, key=lambda b: b['area'])
    lo, hi = find_ter_lo(name)
    if lo is None: return 'no ter'
    relief = max(hi - lo, 1e-6)
    hs = 125.0 * (spec.get('heightScale') or 1.0) / relief
    surface_t2 = big['w'] + big['sw'] / 2.0
    level = (surface_t2 - lo) * hs
    pal = palette(big['lt'])
    spec['water'] = {'level': round(level, 2), 'color': pal['color'], 'deep': pal['deep']}
    json.dump(spec, open(spec_p, 'w'), indent=2)
    return f"water level {level:.1f} ({big['lt']}, area {big['area']:.0f})"

if __name__ == '__main__':
    names = sys.argv[1:]
    if not names:
        for f in sorted(os.listdir(r'C:\TEMP\_WEB\FPSWebTest\maps')):
            if f.endswith('.json'):
                s = json.load(open(rf'C:\TEMP\_WEB\FPSWebTest\maps\{f}'))
                if isinstance(s, dict) and str(s.get('terrain', '')).startswith('t2/'):
                    names.append(f[:-5])
    done, skip = 0, 0
    for n in names:
        r = extract(n)
        if 'level' in r:
            print(n, r); done += 1
        else:
            skip += 1
    print(f'{done} water specs written, {skip} dry/absent')
