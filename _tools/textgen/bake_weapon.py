"""one-pass weapon prep+bake: join pieces, smart UV unwrap, bake mesh maps, export edge masks.
usage: blender --background --python bake_weapon.py -- <outdir> <weapon.blend>"""
import bpy, sys, os
import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index('--')+1:]
outdir = argv[0]
blendpath = argv[1]
os.makedirs(outdir, exist_ok=True)
SIZE = 1024

bpy.ops.wm.read_factory_settings(use_empty=True)
with bpy.data.libraries.load(blendpath, link=False) as (df, dt):
    dt.objects = df.objects
for o in dt.objects:
    bpy.context.scene.collection.objects.link(o)
bpy.context.view_layer.update()

# join all mesh objects via data API on the evaluated depsgraph:
# captures exactly what renders, no selection/view-layer context traps
scene = bpy.context.scene
bpy.context.view_layer.update()  # force depsgraph evaluation before capture - critical
dg = bpy.context.evaluated_depsgraph_get()
src = [o for o in scene.objects if o.type == 'MESH' and not o.hide_render]
print('JOINING', len(src), 'meshes')
verts = []
faces = []
voff = 0
for o in src:
    eo = o.evaluated_get(dg)
    me = eo.to_mesh()
    mw = eo.matrix_world
    for v in me.vertices:
        verts.append(tuple(mw @ v.co))
    for p in me.polygons:
        faces.append(tuple(voff + i for i in p.vertices))
    voff += len(me.vertices)
    eo.to_mesh_clear()
print('joined raw: verts', len(verts), 'faces', len(faces))
me = bpy.data.meshes.new('WPN')
me.from_pydata(verts, [], faces)
me.update()
ob = bpy.data.objects.new('WPN', me)
scene.collection.objects.link(ob)
bpy.context.view_layer.update()
# merge doubles: overlapping duplicate pieces collapse, island count drops
bpy.ops.object.select_all(action='DESELECT')
ob.select_set(True)
bpy.context.view_layer.objects.active = ob
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
pass  # no welding: box corners must survive
bpy.ops.object.mode_set(mode='OBJECT')
print('after merge: verts', len(me.vertices))

# no fusion: voxel remesh melts hard-surface edges, and welding destroys
# boxy geometry. Overlapping pieces keep their own surfaces; smart_project
# handles the rest. Same approach that worked for the maces.
print('no fuse: verts', len(ob.data.vertices))
for p in ob.data.polygons:
    p.use_smooth = True

# fresh non-overlapping UVs
if not ob.data.uv_layers:
    ob.data.uv_layers.new(name='UVMap')
print('UVL pre', len(ob.data.uv_layers))
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=1.0, island_margin=0.015, area_weight=True)
bpy.ops.object.mode_set(mode='OBJECT')
print('UVDONE layers', len(ob.data.uv_layers))

# re-home into scene root: ops like bake ignore objects in odd/hidden collections
for c in list(ob.users_collection):
    c.objects.unlink(ob)
scene.collection.objects.link(ob)
ob.hide_viewport = False
try:
    ob.hide_set(False)
except Exception:
    pass

def emission_mat(name, build):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear()
    N = nt.nodes.new; L = nt.links.new
    out = N("ShaderNodeOutputMaterial")
    em = N("ShaderNodeEmission")
    L(em.outputs[0], out.inputs[0])
    build(nt, N, L, em)
    return m

def bake_to(m, imgname, size=SIZE, margin=16):
    ob.data.materials.clear()
    ob.data.materials.append(m)
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 8
    img = bpy.data.images.get(imgname) or bpy.data.images.new(imgname, width=size, height=size)
    img.scale(size, size)
    nt = m.node_tree
    imgn = nt.nodes.new("ShaderNodeTexImage")
    imgn.image = img
    nt.nodes.active = imgn
    imgn.select = True
    bpy.ops.object.select_all(action='DESELECT')
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.bake(type='EMIT', margin=margin, use_clear=True)
    img.filepath_raw = outdir + '/' + imgname + ".png"
    img.file_format = 'PNG'
    img.save()
    print("MAPBAKED", imgname)
    nt.nodes.remove(imgn)

def build_pos(nt, N, L, em):
    tc = N("ShaderNodeTexCoord")
    L(tc.outputs["Generated"], em.inputs["Color"])
bake_to(emission_mat("mm_pos", build_pos), "map_pos")

def build_nrm(nt, N, L, em):
    g = N("ShaderNodeNewGeometry")
    vm = N("ShaderNodeVectorMath"); vm.operation = 'MULTIPLY_ADD'
    L(g.outputs["Normal"], vm.inputs[0])
    vm.inputs[1].default_value = (0.5,0.5,0.5)
    vm.inputs[2].default_value = (0.5,0.5,0.5)
    L(vm.outputs[0], em.inputs["Color"])
bake_to(emission_mat("mm_nrm", build_nrm), "map_normal")

# real AO
m_ao = bpy.data.materials.new("mm_ao")
m_ao.use_nodes = True
ob.data.materials.clear()
ob.data.materials.append(m_ao)
scene.render.engine = "CYCLES"
scene.cycles.samples = 64
img = bpy.data.images.new("map_ao", width=SIZE, height=SIZE)
imgn = m_ao.node_tree.nodes.new("ShaderNodeTexImage")
imgn.image = img
m_ao.node_tree.nodes.active = imgn
imgn.select = True
bpy.ops.object.select_all(action='DESELECT')
ob.select_set(True)
bpy.context.view_layer.objects.active = ob
bpy.ops.object.bake(type='AO', margin=16, use_clear=True)
img.filepath_raw = outdir + "/map_ao.png"
img.file_format = 'PNG'
img.save()
print("MAPBAKED map_ao")

def build_edgeao(nt, N, L, em):
    ao = N("ShaderNodeAmbientOcclusion")
    ao.inputs["Distance"].default_value = 0.25
    ao.inside = True
    L(ao.outputs["Color"], em.inputs["Color"])
scene.cycles.samples = 32
bake_to(emission_mat("mm_edgeao", build_edgeao), "map_edgeao")

def build_noise(nt, N, L, em):
    tc = N("ShaderNodeTexCoord")
    outs = []
    for sc in (5.0, 15.0, 45.0):
        n = N("ShaderNodeTexNoise"); n.noise_dimensions='3D'
        n.inputs["Scale"].default_value = sc
        n.inputs["Detail"].default_value = 3.0
        L(tc.outputs["Generated"], n.inputs["Vector"])
        outs.append(n.outputs["Fac"])
    cb = N("ShaderNodeCombineColor")
    L(outs[0], cb.inputs[0]); L(outs[1], cb.inputs[1]); L(outs[2], cb.inputs[2])
    L(cb.outputs[0], em.inputs["Color"])
scene.cycles.samples = 8
bake_to(emission_mat("mm_noise", build_noise), "map_noise")

def build_noise2(nt, N, L, em):
    tc = N("ShaderNodeTexCoord")
    outs = []
    for sc, det in ((9.0,5.0),(25.0,2.0),(90.0,1.5)):
        n = N("ShaderNodeTexNoise"); n.noise_dimensions='3D'
        n.inputs["Scale"].default_value = sc
        n.inputs["Detail"].default_value = det
        n.inputs["Roughness"].default_value = 0.8
        n.inputs["Distortion"].default_value = 0.5
        mp = N("ShaderNodeMapping")
        L(tc.outputs["Generated"], mp.inputs["Vector"])
        mp.inputs["Location"].default_value = (3.7, 1.3, 5.1)
        L(mp.outputs["Vector"], n.inputs["Vector"])
        outs.append(n.outputs["Fac"])
    cb = N("ShaderNodeCombineColor")
    L(outs[0], cb.inputs[0]); L(outs[1], cb.inputs[1]); L(outs[2], cb.inputs[2])
    L(cb.outputs[0], em.inputs["Color"])
bake_to(emission_mat("mm_noise2", build_noise2), "map_noise2")

# --- geometric sharp-edge masks, splatted into UV space ---
me = ob.data
uvl = me.uv_layers[0].data
from collections import defaultdict
face_normals = defaultdict(list)
for poly in me.polygons:
    n = len(poly.vertices)
    for i in range(n):
        key = tuple(sorted((poly.vertices[i], poly.vertices[(i+1) % n])))
        face_normals[key].append(poly.normal)
sharp = {}
for key, ns in face_normals.items():
    if len(ns) == 1:
        sharp[key] = 1.0
    else:
        d = max(-1.0, min(1.0, ns[0].dot(ns[1])))
        ang = np.arccos(d)
        sharp[key] = float(min(1.0, ang / 1.1)) if ang > 0.35 else 0.0

core = np.zeros((SIZE, SIZE), dtype=np.float32)
halo = np.zeros((SIZE, SIZE), dtype=np.float32)
def splat(buf, x, y, w):
    xi = int(round(x)); yi = int(round(y))
    if 0 <= xi < SIZE and 0 <= yi < SIZE and w > buf[yi, xi]:
        buf[yi, xi] = w

for poly in me.polygons:
    n = len(poly.vertices)
    for i in range(n):
        key = tuple(sorted((poly.vertices[i], poly.vertices[(i+1) % n])))
        sev = sharp.get(key, 0.0)
        if sev <= 0: continue
        li0 = poly.loop_start + i
        li1 = poly.loop_start + (i+1) % n
        uv0 = uvl[li0].uv; uv1 = uvl[li1].uv
        px0, py0 = uv0.x*(SIZE-1), uv0.y*(SIZE-1)
        px1, py1 = uv1.x*(SIZE-1), uv1.y*(SIZE-1)
        dist = max(1.0, float(np.hypot(px1-px0, py1-py0)))
        steps = int(dist * 1.5) + 1
        for s in range(steps):
            t = s / max(1, steps-1)
            px = px0 + (px1-px0)*t; py = py0 + (py1-py0)*t
            splat(core, px, py, sev)
            hw = sev * 0.6
            for ox, oy, fall in ((0,0,1.0),(1,0,0.55),(-1,0,0.55),(0,1,0.55),(0,-1,0.55),(2,0,0.3),(-2,0,0.3),(0,2,0.3),(0,-2,0.3),(1,1,0.35),(1,-1,0.35),(-1,1,0.35),(-1,-1,0.35)):
                splat(halo, px+ox, py+oy, hw*fall)

def dilate(b):
    p = np.pad(b, 1)
    return np.maximum.reduce([p[:-2,:-2],p[:-2,1:-1],p[:-2,2:],p[1:-1,:-2],p[1:-1,1:-1],p[1:-1,2:],p[2:,:-2],p[2:,1:-1],p[2:,2:]])
for _ in range(3):
    core = dilate(core)
    halo = dilate(halo)

np.save(outdir + '/map_edgecore.npy', np.clip(core, 0, 1).astype(np.float32))
np.save(outdir + '/map_edgehalo.npy', np.clip(halo, 0, 1).astype(np.float32))
print('EDGESDONE')

# save the prepped mesh for later rendering
bpy.ops.wm.save_as_mainfile(filepath=outdir + '/prepped.blend')
print('WEAPONBAKE DONE')
