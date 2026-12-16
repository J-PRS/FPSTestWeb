# Longbow viewmodel asset - chunky machined-metal war bow.
# Builds in headless Blender (blender -b -P mk_longbow.py), exports
# client/public/weapons/w50_baked.glb with the animation contract the
# client's tickLongbow expects:
#   armU / armD      - empties at the limb pivots (0, +-0.28, -0.02),
#                      limbs modeled in ARM-LOCAL space extending +-Y,
#                      string tip nub landing at local (0, +-0.41, hook).
#   everything else  - static child meshes of the root.
# Coordinates are authored directly in three.js space (Y up, -Z forward,
# shooter/string on +Z) and exported with export_yup=False so numbers
# pass through untouched. Blender's viewport shows it lying sideways -
# irrelevant, the build is headless.
#
# Design language: machine-shop industrial, NOT sci-fi. Milled billet
# riser with lightening pockets and a center-shot window, spring-steel
# limb plates carrying a continuous cup curve (a strung bow's belly-in
# arc - the curve is baked into the rest mesh so draw flex reads as
# tension, not as a hinge at the pocket), black-oxide hex bolts, brass
# pivot caps as the single accent.

import bpy
import math
import os
from mathutils import Vector

# ---------------- contract dimensions (must match weaponsGeoLongbow) --
ARM_Y = 0.28       # pivot height above/below grip
ARM_LEN = 0.40     # limb length root->tip
TIP_NUB_Y = 0.41   # camDist = ARM_LEN + 0.01 - the string solver attach
HOOK_Z = 0.026     # recurve hook forward offset at the tip
PIVOT_Z = -0.02    # pivot plane, forward of riser center
ARROW_Y = 0.05     # arrow pass height
OUT_GLB = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                       '..', '..', 'client', 'public', 'weapons', 'w50_baked.glb')

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# ---------------- materials -------------------------------------------
def mat(name, rgb, metallic=0.9, rough=0.45):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = (*rgb, 1)
    bsdf.inputs['Metallic'].default_value = metallic
    bsdf.inputs['Roughness'].default_value = rough
    return m

STEEL = mat('steel', (0.34, 0.36, 0.39), 0.95, 0.38)      # machined limbs/riser faces
DARK = mat('darkoxide', (0.09, 0.10, 0.11), 0.85, 0.5)    # black-oxide hardware, grip
BRASS = mat('brass', (0.55, 0.38, 0.14), 0.95, 0.3)       # pivot cap accent

# ---------------- helpers ----------------------------------------------
def link(obj, parent=None):
    scene.collection.objects.link(obj)
    if parent:
        obj.parent = parent
    return obj

def empty(name, loc, parent=None):
    o = bpy.data.objects.new(name, None)
    o.location = loc
    return link(o, parent)

def adopt(o, parent):
    """Parent without moving the mesh: everything here is authored in ONE
    world space (the bow's three.js frame) and parenting is purely
    organizational - matrix_parent_inverse carries the compensation, the
    same thing the Blender UI does interactively."""
    if parent:
        mw = o.matrix_world.copy()
        o.parent = parent
        o.matrix_parent_inverse = parent.matrix_world.inverted()
        o.matrix_basis = parent.matrix_world.inverted() @ mw
    return o

def box(name, dims, loc, material, bevel=0.0, parent=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.active_object
    o.name = name
    o.scale = (dims[0], dims[1], dims[2])
    bpy.ops.object.transform_apply(scale=True)
    if bevel > 0:
        mod = o.modifiers.new('bev', 'BEVEL')
        mod.width = bevel
        mod.segments = 2
        bpy.ops.object.modifier_apply(modifier='bev')
    o.data.materials.append(material)
    adopt(o, parent)
    return o

def cyl(name, r, depth, loc, material, verts=12, rot=(0, 0, 0), parent=None):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    o.data.materials.append(material)
    adopt(o, parent)
    return o

def hexbolt(name, r, depth, loc, material, rot=(0, 0, 0), parent=None):
    # hex head = 6-sided cylinder, washer flange under it - machined tell
    head = cyl(name, r, depth, loc, material, verts=6, rot=rot, parent=parent)
    return head

def loft_plate(name, path, widths, thicks, material, parent=None, rseg=1):
    """Loft a rounded-rect plate along a curved centerline.
    path: list of (x,y,z) centerline points, widths/thicks per point.
    The cross-section lies in the plane perpendicular to the local
    tangent; frames are parallel-transported minimal twist for the
    planar limb curves here, X stays the face normal axis.
    """
    n = len(path)
    # ring points: octagonal rounded-rect cross-section
    # rx = half width (X), rz = half thickness (Z)
    verts = []
    faces = []
    RING = 8
    for i in range(n):
        p = Vector(path[i])
        if i == 0:
            t = (Vector(path[1]) - Vector(path[0])).normalized()
        elif i == n - 1:
            t = (Vector(path[-1]) - Vector(path[-2])).normalized()
        else:
            t = (Vector(path[i + 1]) - Vector(path[i - 1])).normalized()
        # x-axis of the section: world X mostly (limb plates are planar
        # in Y-Z), re-orthogonalized against the tangent
        xa = Vector((1, 0, 0)) - t * t.dot(Vector((1, 0, 0)))
        if xa.length < 1e-6:
            xa = Vector((0, 0, 1))
        xa.normalize()
        za = t.cross(xa).normalized()
        rx = widths[i] / 2
        rz = thicks[i] / 2
        c = 0.42  # octagon corner cut fraction - the machined-chamfer read
        for k, (sx, sz) in enumerate([
                (1, c), (c, 1), (-c, 1), (-1, c),
                (-1, -c), (-c, -1), (c, -1), (1, -c)]):
            v = p + xa * (sx * rx) + za * (sz * rz)
            verts.append(tuple(v))
    for i in range(n - 1):
        for k in range(RING):
            a = i * RING + k
            b = i * RING + (k + 1) % RING
            faces.append((a, b, b + RING, a + RING))
    faces.append(tuple(range(RING - 1, -1, -1)))
    faces.append(tuple((n - 1) * RING + k for k in range(RING)))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    o = bpy.data.objects.new(name, mesh)
    o.data.materials.append(material)
    link(o)
    adopt(o, parent)
    return o

# ---------------- root --------------------------------------------------
root = empty('bowroot', (0, 0, 0))

# ---------------- riser: machined billet with center-shot window -------
# Spine above and below the window, joined by the shelf (window floor)
# and the back wall - chunky milled beam, not a skeleton.
# Upper riser (above arrow pass): y 0.075 .. 0.34
box('riserHi', (0.055, 0.27, 0.07), (0, 0.21, -0.01), STEEL, bevel=0.008, parent=root)
# Lower riser: y -0.34 .. 0.028
box('riserLo', (0.06, 0.37, 0.075), (0, -0.155, -0.012), STEEL, bevel=0.008, parent=root)
# Back bridge tying the window shut behind the arrow pass (shooter side
# is +Z; the bridge must not block the pass, so it sits at the back of
# the section, thin) - actually the arrow flies -Z through the window so
# NO material may cross y 0.032..0.068 at any z. The join lives in the
# shelf and in the grip mass below instead.
# Grip swell below the window - where the hand goes, slight palm swell.
box('gripCore', (0.052, 0.13, 0.052), (0, -0.045, 0.004), STEEL, bevel=0.01, parent=root)
# Grip wrap - dark banded sleeve: fat low-poly cylinder + ring grooves.
grip = cyl('gripWrap', 0.041, 0.115, (0, -0.05, 0.004), DARK, verts=10, parent=root)
# Arrow shelf - the window floor, reaching forward into the aim line and
# back into the riser mass. The nocked arrow rides its top face.
box('shelf', (0.016, 0.010, 0.09), (0, 0.033, -0.01), DARK, bevel=0.003, parent=root)
# shelf root bracket - fills the joint where shelf meets lower riser

# Limb pockets - squared blocks at the riser ends the limbs bolt into.
for side in (1, -1):
    box(f'pocket{side}', (0.062, 0.085, 0.055), (0, side * 0.315, -0.01), STEEL, bevel=0.006, parent=root)

# ---------------- limbs -------------------------------------------------
# Arm-local space: the limb extends +-Y from its pivot, the cup curve
# arcs toward +Z (shooter side - the strung-bow belly), recurve hook at
# the tip kicks back toward -Z (forward). Curve shape is what kills the
# 'hinged sticks' read: continuous bend, maximum curvature mid-outer
# limb like a real working limb.
def limb_path(side):
    pts = []
    # parametric cup: starts flat at root, curvature peaks ~70% out,
    # tip hooks forward. Authored by hand-tuned stations, y along limb,
    # z toward shooter (+z).
    stations = [
        # y, z(cup), width, thick - gentle continuous cup, limbs spring
        # slightly FORWARD of the riser plane (negative z start) so the
        # plates read as separate bolted-on limbs, not a continuation of
        # the riser curve. Peak cup at the working mid-limb, tips hooking
        # forward - the working-recurve read.
        (0.00, -0.012, 0.095, 0.040),
        (0.06, -0.008, 0.088, 0.036),
        (0.13, 0.002, 0.077, 0.030),
        (0.20, 0.016, 0.064, 0.024),
        (0.27, 0.031, 0.050, 0.019),
        (0.33, 0.043, 0.037, 0.016),
        (0.38, 0.049, 0.027, 0.013),
        (0.41, 0.048, 0.023, 0.012),  # recurve onset - cup flattens
        (0.43, 0.040, 0.020, 0.011),  # hook kicks forward past the tip nub
    ]
    for y, z, w, t in stations:
        pts.append(((0, side * y, z), w, t))
    return pts

for side in (1, -1):
    sname = 'U' if side > 0 else 'D'
    pivot = empty(f'arm{sname}', (0, side * ARM_Y, PIVOT_Z), root)
    # dependency graph must evaluate the pivot's world matrix before the
    # children adopt() reads it - the pivot is fresh this frame.
    bpy.context.view_layer.update()
    st = limb_path(side)
    # Path authored in WORLD space: arm-local (0, +-y, z) shifted by the
    # pivot position. adopt() then writes the correct relative transforms
    # and in-game rotation of the pivot swings the whole limb rigidly.
    path = [(p[0], p[1] + side * ARM_Y, p[2] + PIVOT_Z) for p, w, t in st]
    widths = [w for p, w, t in st]
    thicks = [t for p, w, t in st]
    limb = loft_plate(f'limb{sname}', path, widths, thicks, STEEL, pivot)
    # root reinforcement - the fat machined shoulder where the plate
    # leaves the pocket. Chunky wedge, no air gaps.
    box(f'shoulder{sname}', (0.07, 0.075, 0.042), (0, side * (ARM_Y + 0.028), PIVOT_Z + 0.004), STEEL, bevel=0.006, parent=pivot)
    # string nub at the tip - the solver lands the string at
    # local (0, +-TIP_NUB_Y, hook). Small brass-capped cylinder across X.
    cyl(f'nub{sname}', 0.011, 0.042, (0, side * (ARM_Y + 0.415), PIVOT_Z + 0.046), BRASS, verts=8,
        rot=(0, math.radians(90), 0), parent=pivot)
    # pivot bolt - the hex head + brass cap at the pocket, the one
    # machined accent, on the pivot axis itself.
    hexbolt(f'bolt{sname}', 0.021, 0.072, (0, side * ARM_Y, PIVOT_Z), DARK, rot=(0, math.radians(90), 0), parent=pivot)
    cyl(f'boltcap{sname}', 0.012, 0.076, (0, side * ARM_Y, PIVOT_Z), BRASS, verts=8, rot=(0, math.radians(90), 0), parent=pivot)

# NOTE on the contract: the solver treats the string attach as a point
# at distance camDist ALONG THE LOCAL +-Y of the pivot, rotating rigidly.
# The baked cup means the visual nub sits slightly off that line at rest
# (deliberate - the curve is the whole point); the offset is small
# enough (tip z 0.068 vs hook 0.026 before) that the wire reads wrapped.
# nockZ0/camDist constants in weaponsGeoLongbow may need a nudge after
# the first screenshot - that tuning lives client-side by design.

# Solver constants ride the GLB as custom props (glTF extras -> three.js
# userData): the baked cup means REST ROTATION IS ZERO (the curve is in
# the mesh, not in a sweep angle), camDist/hook locate the tip nub in
# arm-local, nockZ0 is the rest string plane derived from the actual
# nub z so rest string lands tip-to-tip taut.
root['bg_armY'] = ARM_Y
root['bg_sweep'] = 0.0
root['bg_camDist'] = TIP_NUB_Y
root['bg_camR'] = 0.011
root['bg_nockY'] = ARROW_Y
root['bg_nockZ0'] = PIVOT_Z + 0.046  # nub plane at rest
root['bg_drawMax'] = 0.26
root['bg_hookZ'] = 0.046

# ---------------- export ------------------------------------------------
for o in bpy.context.selected_objects:
    o.select_set(False)
root.select_set(True)
for ch in root.children_recursive:
    ch.select_set(True)

os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=os.path.abspath(OUT_GLB),
    export_format='GLB',
    export_yup=False,          # coords authored in three.js space - pass through
    use_selection=True,
    export_apply=True,
)
print(f'WROTE {os.path.abspath(OUT_GLB)}')
