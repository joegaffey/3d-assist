"""Build a small review scene and export models/sample.glb.

Run with:
    scripts/blender-headless.sh --python scripts/make-sample.py

An optional output path can be passed after ``--``:
    ... --python scripts/make-sample.py -- /path/to/model.glb
"""

import math
import os
import sys

import bpy
from mathutils import Vector


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_OUTPUT = os.path.join(ROOT, "models", "sample.glb")


def output_path():
    if "--" in sys.argv:
        extra = sys.argv[sys.argv.index("--") + 1 :]
        if extra:
            return os.path.abspath(extra[0])
    return DEFAULT_OUTPUT


def reset_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for datablocks in (
        bpy.data.meshes,
        bpy.data.materials,
        bpy.data.cameras,
        bpy.data.lights,
    ):
        for block in list(datablocks):
            if block.users == 0:
                datablocks.remove(block)


def material(name, color, metallic=0.0, roughness=0.4, emission=None):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 0.6
    return mat


def assign(obj, mat):
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def bevel(obj, width=0.04, segments=4):
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    modifier = obj.modifiers.new("Soft edges", "BEVEL")
    modifier.width = width
    modifier.segments = segments
    modifier.limit_method = "ANGLE"
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    obj.select_set(False)


def smooth(obj):
    for polygon in obj.data.polygons:
        polygon.use_smooth = True


def cube(name, location, scale, mat):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bevel(obj, 0.055, 5)
    assign(obj, mat)
    return obj


def sphere(name, location, radius, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=48, ring_count=24, radius=radius, location=location
    )
    obj = bpy.context.object
    obj.name = name
    smooth(obj)
    assign(obj, mat)
    return obj


def cylinder(name, location, radius, depth, mat, vertices=64):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=vertices, radius=radius, depth=depth, location=location
    )
    obj = bpy.context.object
    obj.name = name
    smooth(obj)
    bevel(obj, 0.025, 3)
    assign(obj, mat)
    return obj


def torus(name, location, major_radius, minor_radius, mat, rotation=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_torus_add(
        major_segments=64,
        minor_segments=18,
        major_radius=major_radius,
        minor_radius=minor_radius,
        location=location,
        rotation=rotation,
    )
    obj = bpy.context.object
    obj.name = name
    smooth(obj)
    assign(obj, mat)
    return obj


def cone(name, location, radius, depth, mat, rotation=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_cone_add(
        vertices=64,
        radius1=radius,
        radius2=0.012,
        depth=depth,
        location=location,
        rotation=rotation,
    )
    obj = bpy.context.object
    obj.name = name
    smooth(obj)
    assign(obj, mat)
    return obj


def add_camera():
    bpy.ops.object.camera_add(location=(6.2, -8.4, 4.8))
    cam = bpy.context.object
    cam.name = "Review Camera"
    target = Vector((0.1, 0.1, 1.0))
    cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = cam
    return cam


def add_lights():
    bpy.ops.object.light_add(type="AREA", location=(4.5, -4.0, 6.5))
    key = bpy.context.object
    key.name = "Key Light"
    key.data.energy = 700
    key.data.shape = "DISK"
    key.data.size = 4.0
    key.rotation_euler = (math.radians(28), 0, math.radians(48))

    bpy.ops.object.light_add(type="AREA", location=(-4.5, 1.0, 3.2))
    fill = bpy.context.object
    fill.name = "Fill Light"
    fill.data.energy = 260
    fill.data.size = 5.0
    fill.rotation_euler = (math.radians(76), 0, math.radians(-58))

    bpy.ops.object.light_add(type="AREA", location=(0.0, 5.0, 4.0))
    rim = bpy.context.object
    rim.name = "Rim Light"
    rim.data.energy = 380
    rim.data.size = 3.0
    rim.rotation_euler = (math.radians(-72), 0, 0)


def build():
    reset_scene()
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 1000
    scene.world.color = (0.015, 0.02, 0.03)

    slate = material("Slate", (0.045, 0.058, 0.078), metallic=0.15, roughness=0.62)
    graphite = material("Graphite", (0.11, 0.13, 0.17), metallic=0.35, roughness=0.36)
    amber = material("Amber", (0.97, 0.54, 0.16), metallic=0.25, roughness=0.28)
    teal = material("Teal", (0.14, 0.74, 0.65), metallic=0.12, roughness=0.24)
    blue = material("Blue", (0.24, 0.42, 0.96), metallic=0.18, roughness=0.3)
    coral = material("Coral", (0.96, 0.33, 0.45), metallic=0.1, roughness=0.3)
    lime = material("Lime", (0.58, 0.86, 0.3), metallic=0.08, roughness=0.34)
    ivory = material("Ivory", (0.93, 0.9, 0.84), metallic=0.0, roughness=0.45)

    cylinder("Display Base", (0, 0, -0.1), 4.3, 0.2, graphite)
    cylinder("Display Inset", (0, 0, 0.015), 3.9, 0.03, slate)
    cube("Review Cube", (0, 0, 0.95), (1.45, 1.45, 1.45), amber)
    sphere("Accent Sphere", (1.95, -0.35, 0.72), 0.56, teal)
    cylinder("Cylinder Stack", (-1.95, 0.15, 0.68), 0.44, 0.82, blue)
    cylinder("Cylinder Cap", (-1.95, 0.15, 1.17), 0.58, 0.12, ivory)
    torus("Torus Ring", (0.25, 1.85, 0.28), 0.55, 0.095, coral)
    torus(
        "Torus Arch",
        (2.25, 1.35, 0.8),
        0.62,
        0.085,
        lime,
        rotation=(math.radians(90), 0, math.radians(18)),
    )
    cone("Cone Marker", (-0.55, -2.0, 0.48), 0.38, 0.92, ivory)
    cube("Step Block", (2.05, 1.04, 0.18), (0.8, 0.55, 0.32), graphite)
    sphere("Small Orb", (-0.25, -2.02, 1.02), 0.19, coral)

    add_camera()
    add_lights()


def export(path):
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    for obj in bpy.context.scene.objects:
        obj.select_set(obj.type == "MESH")
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_cameras=False,
        export_lights=False,
        export_extras=True,
        export_yup=True,
    )


def main():
    build()
    path = output_path()
    export(path)
    print(f"[make-sample] wrote {path}")


def run():
    try:
        main()
    except Exception:
        import traceback

        traceback.print_exc()
        sys.stdout.flush()
        sys.stderr.flush()
        os._exit(1)
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)


if __name__ == "__main__":
    run()
