"""lineup render: all 4 weapons with their hand-painted textures, emission/unlit, smooth shaded."""
import bpy, math, mathutils, sys

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

JOBS = [
    # (blend, object_name or None=first mesh, texture, rotz_deg)
    ('C:/TEMP/_WEB/FPSWebTest/assets/mace_1.blend', 'Cube.028', 'C:/TEMP/_WEB/FPSWebTest/assets/mace1_shots/versions/mm_mace1_v28d.png', 0),
    ('C:/TEMP/_WEB/FPSWebTest/assets/mace1_shots/maps_mace2/prepped.blend', 'WPN', 'C:/TEMP/_WEB/FPSWebTest/assets/mace1_shots/versions/mm_mace2_v28d.png', 0),
    ('C:/TEMP/_WEB/FPSWebTest/assets/mace1_shots/maps_mace3/prepped.blend', 'WPN', 'C:/TEMP/_WEB/FPSWebTest/assets/mace1_shots/versions/mm_mace3_v28d.png', 0),
    ('C:/TEMP/_WEB/FPSWebTest/assets/mace1_shots/maps_hammer/prepped.blend', 'WPN', 'C:/TEMP/_WEB/FPSWebTest/assets/mace1_shots/versions/mm_hammer_v28d.png', -90),
]

TARGET_H = 4.0
x = 0.0
placed = []
for blend, objname, texpath, rotz in JOBS:
    try:
        with bpy.data.libraries.load(blend, link=False) as (data_from, data_to):
            data_to.objects = data_from.objects
    except Exception as e:
        print('SKIP', blend, e)
        continue
    meshes = [o for o in data_to.objects if o.type == 'MESH']
    if objname == 'WPN':
        pick = [o for o in meshes if o.name.startswith('WPN')]
        meshes = pick or meshes
    elif objname:
        pick = [o for o in meshes if o.name == objname]
        meshes = pick or meshes
    if not meshes:
        print('SKIP-nomesh', blend)
        continue
    # join if multiple
    for o in meshes:
        scene.collection.objects.link(o)
    bpy.context.view_layer.update()
    if len(meshes) > 1:
        bpy.ops.object.select_all(action='DESELECT')
        for o in meshes:
            o.select_set(True)
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.object.convert(target='MESH')
        bpy.ops.object.join()
        joined = bpy.context.view_layer.objects.active
    else:
        joined = meshes[0]
    for p in joined.data.polygons:
        p.use_smooth = True
    # textured emission material
    try:
        img = bpy.data.images.load(texpath)
    except Exception as e:
        print('SKIP-tex', texpath, e)
        continue
    img.colorspace_settings.name = 'sRGB'
    m = bpy.data.materials.new('tex')
    m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    tx = nt.nodes.new("ShaderNodeTexImage")
    tx.image = img
    nt.links.new(tx.outputs["Color"], em.inputs["Color"])
    nt.links.new(em.outputs[0], out.inputs[0])
    joined.data.materials.clear()
    joined.data.materials.append(m)
    # measure + normalize
    mn = mathutils.Vector((1e9,)*3); mx = mathutils.Vector((-1e9,)*3)
    for c in joined.bound_box:
        w = joined.matrix_world @ mathutils.Vector(c)
        for i in range(3):
            mn[i] = min(mn[i], w[i]); mx[i] = max(mx[i], w[i])
    h = max(mx.z - mn.z, 0.001)
    s = TARGET_H / h
    width = max((mx.x - mn.x) * s, (mx.y - mn.y) * s)
    rot = mathutils.Matrix.Rotation(math.radians(rotz), 4, 'Z') if rotz else mathutils.Matrix.Identity(4)
    joined.matrix_world = mathutils.Matrix.Translation((x + width/2 - mn.x*s, 0, -mn.z*s)) @ mathutils.Matrix.Scale(s, 4) @ rot @ joined.matrix_world
    x += width + 1.6
    placed.append((blend.split('/')[-1], round(h, 1)))

print('PLACED', placed)
if not placed:
    print('NOTHING PLACED')
    sys.exit(1)
total_w = x - 1.6
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
scene.collection.objects.link(cam)
cx = total_w/2
dist = total_w * 0.62 + 6
cam.location = (cx, -dist, TARGET_H/2 + 0.2)
d = mathutils.Vector((cx, 0, TARGET_H/2)) - mathutils.Vector(cam.location)
cam.rotation_euler = d.to_track_quat('-Z','Y').to_euler()
cam.data.lens = 32
cam.data.clip_end = 1000
scene.camera = cam

w = bpy.data.worlds.new('w'); scene.world = w
w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = (0.2, 0.2, 0.22, 1)

try:
    scene.render.engine = 'BLENDER_EEVEE_NEXT'
except Exception:
    scene.render.engine = 'BLENDER_EEVEE'
scene.view_settings.view_transform = 'Standard'
scene.render.resolution_x = 1600
scene.render.resolution_y = 700
scene.render.filepath = 'C:/TEMP/_WEB/FPSWebTest/assets/mace1_shots/versions/lineup_textured_v27.png'
bpy.ops.render.render(write_still=True)
print('LINEUP TEX DONE')
