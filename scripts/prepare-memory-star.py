"""Bake the original CortexClip memory-star mesh with Blender.

blender -b --factory-startup -P scripts/prepare-memory-star.py -- [--preview sheet.png]
"""

import argparse
import json
import math
from pathlib import Path
import sys

import bmesh
import bpy
from mathutils import Euler, Vector


def make_crystal():
    # A square shoulder on each of the six axes joins the central body to a
    # cut tip. Shared cube corners are the valleys between adjacent rays.
    vertices = []
    faces = []
    corners = {}
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                corners[sx, sy, sz] = len(vertices)
                vertices.append(Vector((sx * .285, sy * .285, sz * .285)))

    for axis, tip_length in enumerate((.96, 1.0, .93)):
        for sign in (-1, 1):
            axis_u = (axis + 1) % 3
            axis_v = (axis + 2) % 3
            rim = []
            shoulder = []
            for u, v in ((1, 1), (1, -1), (-1, -1), (-1, 1)):
                corner = [0, 0, 0]
                corner[axis], corner[axis_u], corner[axis_v] = sign, u, v
                rim.append(corners[tuple(corner)])
                # Offset this square azimuthally to catch the light on
                # different triangles as the chart rolls over either pole.
                point = Vector((0., 0., 0.))
                point[axis] = sign * .52
                point[axis_u] = u * .148 - v * sign * .028
                point[axis_v] = v * .148 + u * sign * .028
                shoulder.append(len(vertices))
                vertices.append(point)

            tip = Vector((0., 0., 0.))
            tip[axis] = sign * tip_length
            peak = len(vertices)
            vertices.append(tip)
            for j in range(4):
                k = (j + 1) % 4
                faces.extend(((rim[j], rim[k], shoulder[k]),
                              (rim[j], shoulder[k], shoulder[j]),
                              (shoulder[j], shoulder[k], peak)))

    mesh = bpy.data.meshes.new("CortexClip | memory crystal")
    mesh.from_pydata(vertices, [], faces)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    assert all(e.is_manifold and e.is_contiguous for e in bm.edges)
    assert all(f.calc_area() > .0001 for f in bm.faces)
    assert bm.calc_volume(signed=True) > 0
    assert len(bm.verts) - len(bm.edges) + len(bm.faces) == 2
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    return mesh


def inspection_sheet(mesh, path):
    # Three copies in one orthographic render: face, three-quarter, and back.
    scene = bpy.context.scene
    material = bpy.data.materials.new("Champagne gold")
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (.91, .66, .32, 1)
    shader.inputs["Metallic"].default_value = .52
    shader.inputs["Roughness"].default_value = .29
    mesh.materials.append(material)
    for x, angles in ((-2.05, (0, 0, 0)), (0, (29, -39, 17)), (2.05, (-23, 156, 35))):
        star = bpy.data.objects.new("Inspection crystal", mesh)
        scene.collection.objects.link(star)
        star.location.x = x
        star.rotation_euler = Euler(tuple(math.radians(a) for a in angles), 'XYZ')
    camera = bpy.data.cameras.new("Orthographic")
    camera.type = 'ORTHO'
    camera.ortho_scale = 6.35
    scene.camera = bpy.data.objects.new("Inspection camera", camera)
    scene.collection.objects.link(scene.camera)
    scene.camera.location = (0, 0, 8)
    for position, power, size, tint in (((-3, 4, 5), 650, 3.2, (1., .91, .79)),
                                         ((4, 1, 4), 410, 3.8, (.66, .78, 1.)),
                                         ((1, -4, 0), 300, 3., (.76, .63, 1.))):
        data = bpy.data.lights.new("Area", type='AREA')
        data.energy, data.size, data.color = power, size, tint
        lamp = bpy.data.objects.new("Inspection light", data)
        scene.collection.objects.link(lamp)
        lamp.location = position
        lamp.rotation_euler = (-lamp.location).to_track_quat('-Z', 'Y').to_euler()
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 12
    scene.world.color = (.025, .029, .048)
    scene.render.resolution_x, scene.render.resolution_y = 768, 286
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.filepath = str(path.resolve())
    bpy.ops.render.render(write_still=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    default_output = Path(__file__).resolve().parents[1] / 'src/components/graph/memoryStarMesh.json'
    parser.add_argument('--output', type=Path, default=default_output)
    parser.add_argument('--preview', type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.world = bpy.data.worlds.new("Deep sky")
    mesh = make_crystal()
    result = {
        'source': 'Original CortexClip memory crystal; generated in Blender by scripts/prepare-memory-star.py',
        'vertices': [[round(v, 5) for v in p.co] for p in mesh.vertices],
        'faces': [list(f.vertices) for f in mesh.polygons],
    }
    args.output.write_text(json.dumps(result, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f"Validated closed crystal: {len(mesh.vertices)} vertices, {len(mesh.polygons)} triangular facets.")
    if args.preview:
        inspection_sheet(mesh, args.preview)


if __name__ == '__main__':
    main()
