# Render preview shots of the exported w50_baked.glb for fast iteration.
# blender -b --factory-startup -P render_preview.py -- <outprefix>
# Writes <outprefix>_side.png (shooter's-eye profile, the money shot),
# <outprefix>_front.png, <outprefix>_back.png (the shooter-facing read).
import bpy
import sys
import os
import math
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
OUT = argv[0] if argv else '_scratch/lbb'
GLB = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                   '..', '..', 'client', 'public', 'weapons', 'w50_baked.glb')

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.abspath(GLB))
scene = bpy.context.scene

# three.js space passed through: Y up, -Z forward, shooter at +Z.
# Blender camera looks down its own -Z; place cameras accordingly.

def look(cam, target):
    d = Vector(target) - cam.location
    cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()

sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
sun.data.energy = 4
sun.rotation_euler = (math.radians(50), 0, math.radians(30))
scene.collection.objects.link(sun)
w = bpy.data.worlds.new('w')
scene.world = w
w.use_nodes = True
bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
bg.inputs[0].default_value = (0.18, 0.2, 0.24, 1)
bg.inputs[1].default_value = 1.0

cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
cam.data.lens = 50
scene.collection.objects.link(cam)
scene.camera = cam
scene.render.engine = 'BLENDER_EEVEE'
scene.render.resolution_x = 640
scene.render.resolution_y = 640
scene.render.film_transparent = False

# target: bow center a bit above grip
T = (0, 0.0, 0.0)

# The gltf importer already converts the authored three.js coords into
# Blender's Z-up world: bow vertical along +Z, shooter on -Y, aim +Y.
shots = {
    # side profile: the cup curve, the window, the shelf - truth shot.
    'side': (1.7, 0.0, 0.0),
    # shooter-facing: from -Y (behind the string) - what YOU see.
    'back': (0.2, -1.5, 0.05),
    # front 3/4 gunner-facing
    'front': (-0.8, 1.3, 0.35),
}
for name, pos in shots.items():
    cam.location = pos
    look(cam, T)
    scene.render.filepath = os.path.abspath(f'{OUT}_{name}.png')
    bpy.ops.render.render(write_still=True)
    print('WROTE', scene.render.filepath)
