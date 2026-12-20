#!/usr/bin/env python3
"""Convert every maps/t2/dif/*.dif lacking a .glb, in one blender session.

NOTE: io_dif (gitignored, vendored) needs a one-line blender-3.x compat patch
in import_dif.py: "Emission Color" input -> .get fallback to "Emission".
Already applied locally; reapply if the plugin is ever re-vendored.

Run with blender headless, blender 3.x/4.x (io_dif supports 2.8-4.5):

  "C:\Program Files\Blender Foundation\Blender 3.5lender.exe" -b --python _tools/ter2bin/difbatch.py

Then rebake collision for affected maps with _tools/hullbox/tribake.py.
"""
import bpy, sys, os

sys.path.insert(0, os.path.abspath('_tools/io_dif/blender_plugin'))
import io_dif
io_dif.register()

d = 'maps/t2/dif'
glbs = set(f[:-4].lower() for f in os.listdir(d) if f.endswith('.glb'))
todo = [f for f in sorted(os.listdir(d)) if f.endswith('.dif') and f[:-4].lower() not in glbs]
print('TODO:', len(todo))
ok, fail = 0, []
for f in todo:
    src = os.path.abspath(os.path.join(d, f))
    dst = os.path.abspath(os.path.join(d, f[:-4] + '.glb'))
    try:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.dif(filepath=src)
        bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB')
        ok += 1
        print('OK', f)
    except Exception as e:
        fail.append((f, str(e)[:100]))
        print('FAIL', f, str(e)[:80])
print('DONE ok=%d fail=%d' % (ok, len(fail)))
for f, e in fail: print('FAILED:', f, e)
