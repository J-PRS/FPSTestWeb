"""Bake interior collision triangles: real geometry, filtered.
Skips decorative primitives - tiny volume, or trim/light/border materials -
so collision hugs structure and ignores chamfers and grooves."""
import json, struct, os, math, sys

def read_glb(path):
    with open(path, 'rb') as f:
        struct.unpack('<III', f.read(12))
        clen, _ = struct.unpack('<II', f.read(8))
        js = json.loads(f.read(clen))
        blen, btype = struct.unpack('<II', f.read(8))
        binbuf = f.read(blen)
    return js, binbuf

def acc_read(js, binbuf, idx):
    a = js['accessors'][idx]
    bv = js['bufferViews'][a['bufferView']]
    off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    ncomp = {'VEC3': 3, 'SCALAR': 1, 'VEC2': 2, 'VEC4': 4}[a['type']]
    ctype = a.get('componentType', 5126)
    fmt = {5126: 'f', 5123: 'H', 5125: 'I', 5121: 'B'}[ctype]
    size = {'f': 4, 'H': 2, 'I': 4, 'B': 1}[fmt]
    stride = bv.get('byteStride')
    if stride and stride != size * ncomp:
        # interleaved buffer: walk element by element honoring the stride
        vals = []
        for i in range(a['count']):
            vals.extend(struct.unpack_from('<' + fmt * ncomp, binbuf, off + i * stride))
        return vals, a['count'], ncomp
    n = a['count'] * ncomp
    vals = struct.unpack_from('<' + fmt * n, binbuf, off)
    return vals, a['count'], ncomp

def aa_rotate(p, axis, deg):
    x, y, z = axis
    a = math.radians(deg); c, s = math.cos(a), math.sin(a)
    dot = p[0]*x + p[1]*y + p[2]*z
    cr = [y*p[2]-z*p[1], z*p[0]-x*p[2], x*p[1]-y*p[0]]
    return [p[i]*c + cr[i]*s + [x,y,z][i]*dot*(1-c) for i in range(3)]

def client_chain(p, spec):
    x, y, z = p
    x, y, z = x, -z, y          # G_GLB_TO_T2 rotX(+90)
    if spec.get('rot') and spec['rot'][3] % 360:
        x, y, z = aa_rotate([x, y, z], spec['rot'][:3], -spec['rot'][3])
    x, y, z = x, z, y           # SWAP_YZ
    sc = spec.get('scale') or {'x': 1, 'y': 1, 'z': 1}
    x, y, z = x*sc['x'], y*sc['y'], z*sc['z']
    return [x+spec['pos']['x'], y+spec['pos']['y'], z+spec['pos']['z']]

DECOR_MAT = ('TRIM', 'ILIG', 'BORDER', 'LIGHT')
def decorative(size, vol, matname):
    if vol < 0.25: return True            # small props/chamfer chunks
    if any(k in matname.upper() for k in DECOR_MAT): return True
    return False

def main(spec_path):
    spec = json.load(open(spec_path, encoding='utf-8'))
    name = os.path.splitext(os.path.basename(spec_path))[0]
    difdir = os.path.join(os.path.dirname(spec_path), 't2', 'dif')
    outdir = os.path.join(os.path.dirname(spec_path), 't2', name)
    tris = []  # flat f32: 9 per tri
    ntri_file = {}
    for it in spec.get('interiors', []):
        glb = os.path.join(difdir, it['file'].replace('.dif', '.glb'))
        if not os.path.exists(glb):
            print(f"missing glb: {it['file']}"); continue
        js, binbuf = read_glb(glb)
        mats = js.get('materials', [])
        cnt_before = len(tris) // 9
        for mesh in js['meshes']:
            for prim in mesh['primitives']:
                pa = prim.get('attributes', {}).get('POSITION')
                if pa is None: continue
                matname = ''
                if 'material' in prim and prim['material'] < len(mats):
                    matname = mats[prim['material']].get('name', '')
                pos, pcnt, _ = acc_read(js, binbuf, pa)
                a = js['accessors'][pa]
                mn, mx = a['min'], a['max']
                size = [mx[k]-mn[k] for k in range(3)]
                vol = max(size[0], 0.01) * max(size[1], 0.01) * max(size[2], 0.01)
                if decorative(size, vol, matname):
                    continue
                if 'indices' in prim:
                    idx, icnt, _ = acc_read(js, binbuf, prim['indices'])
                    indices = idx
                else:
                    indices = range(pcnt)
                indices = list(indices)
                for t in range(0, len(indices) - 2, 3):
                    for corner in range(3):
                        vi = indices[t + corner]
                        p = [pos[vi*3], pos[vi*3+1], pos[vi*3+2]]
                        w = client_chain(p, it)
                        tris.extend(w)
        ntri_file[it['file']] = len(tris)//9 - cnt_before
    data = struct.pack('<' + 'f'*len(tris), *tris)
    os.makedirs(outdir, exist_ok=True)
    out = os.path.join(outdir, 'hulltris.bin')
    with open(out, 'wb') as f:
        f.write(data)
    print(f"{name}: {len(tris)//9} tris -> {out} ({len(data)//1024}KB)")
    for k, v in sorted(ntri_file.items()):
        print(f"  {k}: {v} tris")

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'maps/raindance_nef.json')
