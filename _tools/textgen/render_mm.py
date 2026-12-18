import bpy, sys, os
from mathutils import Vector

# render an externally-baked diffuse texture on the mace with the standard camera rig.
# usage: blender --background assets/mace_1.blend --python render_mm.py -- <texture.png> <tag>

SIZE = 1024
OUTDIR = "C:/TEMP/_WEB/FPSWebTest/assets/mace1_shots/versions/"
argv = sys.argv[sys.argv.index("--")+1:]
texpath, tag = argv[0], argv[1]

scene = bpy.context.scene
ob = bpy.data.objects["Cube.028"]
for p in ob.data.polygons:
    p.use_smooth = True

img = bpy.data.images.load(texpath)
bm = bpy.data.materials.new("mmprev")
bm.use_nodes = True
bnt = bm.node_tree; bnt.nodes.clear()
bout = bnt.nodes.new("ShaderNodeOutputMaterial")
bem = bnt.nodes.new("ShaderNodeEmission")
btex = bnt.nodes.new("ShaderNodeTexImage")
btex.image = img
img.colorspace_settings.name = "sRGB"
bnt.links.new(btex.outputs["Color"], bem.inputs["Color"])
bnt.links.new(bem.outputs[0], bout.inputs[0])
ob.data.materials.clear()
ob.data.materials.append(bm)

center = Vector((0, 0, -5.4))
cam_data = bpy.data.cameras.new("Cam")
cam = bpy.data.objects.new("Cam", cam_data)
scene.collection.objects.link(cam)
cam.location = center + Vector((0.35, -1, 0.05)).normalized() * 21.0
cam.rotation_euler = (center - cam.location).to_track_quat('-Z', 'Y').to_euler()
cam.data.clip_end = 1000
scene.camera = cam
if not scene.world:
    scene.world = bpy.data.worlds.new("W")
scene.world.use_nodes = True
bg = next(n for n in scene.world.node_tree.nodes if n.type == 'BACKGROUND')
bg.inputs[0].default_value = (0.2, 0.2, 0.22, 1)

scene.render.engine = "BLENDER_EEVEE"
scene.view_settings.view_transform = "Standard"
scene.render.resolution_x = 640
scene.render.resolution_y = 960
scene.render.filepath = OUTDIR + "shot_mm_" + tag + ".png"
bpy.ops.render.render(write_still=True)
hc = Vector((0, 0, -0.2))
cam.location = hc + Vector((0.55, -1, 0.25)).normalized() * 8.5
cam.rotation_euler = (hc - cam.location).to_track_quat('-Z', 'Y').to_euler()
scene.render.filepath = OUTDIR + "head_mm_" + tag + ".png"
bpy.ops.render.render(write_still=True)
print("RENDERED", tag)
