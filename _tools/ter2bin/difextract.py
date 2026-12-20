#!/usr/bin/env python3
"""Extract interior .dif files referenced by map specs but missing locally.

Scans maps/*.json interiors[], then pulls the .dif out of the T2 install's
.vl2 archives (plain zips) into maps/t2/dif/. After extraction, convert to
glb with difbatch.py (blender headless + io_dif plugin).

  python _tools/ter2bin/difextract.py
"""
import zipfile, os, json, glob
from pathlib import Path

T2_BASE = Path(r"D:\[Games]\Tribes2\GameDataase")
OUTDIR = Path("maps/t2/dif")

def main():
    have = set(f[:-4].lower() for f in os.listdir(OUTDIR) if f.endswith('.dif'))
    need = set()
    for p in glob.glob('maps/*.json'):
        try: s = json.load(open(p))
        except Exception: continue
        if not isinstance(s, dict): continue
        for i in s.get('interiors', []) or []:
            if isinstance(i, dict) and 'file' in i:
                b = i['file'].replace('.dif', '').lower()
                if b not in have: need.add(b)
    idx = {}
    for f in os.listdir(T2_BASE):
        if not f.lower().endswith('.vl2'): continue
        try: z = zipfile.ZipFile(T2_BASE / f)
        except Exception: continue
        for n in z.namelist():
            if n.lower().endswith('.dif'):
                idx.setdefault(os.path.basename(n).lower()[:-4], (T2_BASE / f, n))
    got, miss = 0, []
    for b in sorted(need):
        if b in idx:
            zf, entry = idx[b]
            data = zipfile.ZipFile(zf).read(entry)
            (OUTDIR / (b + '.dif')).write_bytes(data)
            got += 1
        else:
            miss.append(b)
    print(f'extracted {got}/{len(need)}; not in archives: {miss}')

if __name__ == '__main__':
    main()
