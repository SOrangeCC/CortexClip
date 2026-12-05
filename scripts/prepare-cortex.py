"""Bake the offline CortexClip mesh and particles using Blender's Python.

blender -b -P scripts/prepare-cortex.py -- <fsaverage5-directory> <output-directory>
The source directory contains Nilearn's pial_{left,right}.gii.gz and
sulc_{left,right}.gii.gz. Short names ending in .gz are also accepted.
Pass --previews to render three orthographic inspections of the baked surface.
"""
import argparse
import base64
import gzip
import json
import sys
import zlib
import xml.etree.ElementTree as ET
from pathlib import Path

import bpy
import numpy as np
from mathutils import Euler, Vector


RECORD = np.dtype([("xyz", "<i2", 3), ("sulcus", "i1"), ("normal", "i1", 3)])
COUNT = 48000
SEED = 573123
SOURCE = "https://github.com/nilearn/nilearn/tree/main/nilearn/datasets/data/fsaverage5"


def gifti(directory, name):
    paths = (directory / (name + ".gii.gz"), directory / (name + ".gz"))
    path = next((p for p in paths if p.is_file()), None)
    if path is None:
        raise FileNotFoundError(paths[0])
    root = ET.fromstring(gzip.decompress(path.read_bytes()))
    arrays = []
    for element in root.findall("DataArray"):
        props = element.attrib
        if (props["Encoding"], props["Endian"], props["ArrayIndexingOrder"]) != (
            "GZipBase64Binary", "LittleEndian", "RowMajorOrder"
        ):
            raise ValueError(f"Unexpected GIFTI encoding in {path}")
        shape = [int(props[f"Dim{i}"]) for i in range(int(props["Dimensionality"]))]
        dtype = {"NIFTI_TYPE_FLOAT32": "<f4", "NIFTI_TYPE_INT32": "<i4"}[props["DataType"]]
        buffer = zlib.decompress(base64.b64decode(element.findtext("Data")), wbits=47)
        arrays.append(np.frombuffer(buffer, dtype=dtype).reshape(shape))
    return arrays


def read_vertices(mesh, property_name):
    result = np.empty(len(mesh.vertices) * 3, dtype=np.float32)
    mesh.vertices.foreach_get(property_name, result)
    return result.reshape(-1, 3)


def prepare_hemisphere(directory, side):
    ras, faces = gifti(directory, "pial_" + side)
    sulcus, = gifti(directory, "sulc_" + side)
    # Display coordinates: anterior points left, superior up, left hemisphere
    # faces the viewer. This permutation retains FreeSurfer's winding.
    xyz = np.column_stack((-(ras[:, 1] + 18) / 88, (ras[:, 2] - 15) / 88, -ras[:, 0] / 88))
    mesh = bpy.data.meshes.new("fsaverage5 pial " + side)
    mesh.from_pydata(xyz.tolist(), [], faces.tolist())
    mesh.update()
    obj = bpy.data.objects.new(mesh.name, mesh)
    bpy.context.collection.objects.link(obj)
    outward = read_vertices(mesh, "normal")
    assert np.mean(np.sum((xyz - xyz.mean(axis=0)) * outward, axis=1)) > 0
    # Deepen existing banks and lift their crowns by less than 1 mm along the
    # original Blender normals. Keep the medial wall and hemisphere gap intact.
    lateral = np.clip((np.abs(ras[:, 0]) - 7) / 22, 0, 1)
    lateral = lateral * lateral * (3 - 2 * lateral)
    relief_mm = -0.92 * np.tanh(sulcus / 0.66) * lateral
    xyz = xyz + outward * (relief_mm[:, None] / 88)
    mesh.vertices.foreach_set("co", np.ascontiguousarray(xyz, dtype=np.float32).ravel())
    mesh.polygons.foreach_set("use_smooth", np.ones(len(faces), dtype=np.bool_))
    mesh.update()
    attribute = mesh.attributes.new("fsaverage5_sulcus", "FLOAT", "POINT")
    attribute.data.foreach_set("value", sulcus)
    return read_vertices(mesh, "co"), faces, read_vertices(mesh, "normal"), sulcus


def records(xyz, normals, sulcus):
    if np.max(np.abs(xyz)) * 25000 >= 32768:
        raise ValueError("Surface exceeds signed 16-bit coordinate range")
    model = np.empty(len(xyz), dtype=RECORD)
    model["xyz"] = np.rint(xyz * 25000)
    model["sulcus"] = np.rint(np.clip(sulcus * .5, -1, 1) * 127)
    model["normal"] = np.rint(normals * 127)
    return base64.b64encode(model.tobytes()).decode("ascii")


def sample(xyz, faces, normals, sulcus):
    rng = np.random.default_rng(SEED)
    tris = xyz[faces]
    area = np.linalg.norm(np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]), axis=1) * .5
    # Reserve a little more screen density for visible convexities, while
    # sampling the medial wall too, so every angle still has a complete surface.
    side = np.clip((np.abs(tris[:, :, 2]).mean(axis=1) - .035) / .24, 0, 1)
    crown = np.clip((.8 - sulcus[faces].mean(axis=1)) / 1.6, 0, 1)
    mass = area * (.45 + .55 * side) * (.82 + .36 * crown)
    cdf = np.cumsum(mass, dtype=np.float64)
    picks = (np.arange(COUNT) + rng.random(COUNT)) * cdf[-1] / COUNT
    chosen = np.searchsorted(cdf, picks)
    # Random order makes each mobile prefix a representative subset of both sides.
    rng.shuffle(chosen)
    corners = faces[chosen]
    root = np.sqrt(rng.random(COUNT))
    edge = root * rng.random(COUNT)
    weights = np.column_stack((1 - root, root - edge, edge))
    points = np.einsum("ij,ijk->ik", weights, xyz[corners])
    interpolated = np.einsum("ij,ijk->ik", weights, normals[corners])
    interpolated /= np.linalg.norm(interpolated, axis=1, keepdims=True)
    depths = np.einsum("ij,ij->i", weights, sulcus[corners])
    return records(points, interpolated, depths)


def render_previews(output):
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x, scene.render.resolution_y = 720, 640
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    shading = scene.display.shading
    shading.light, shading.color_type = "STUDIO", "SINGLE"
    shading.single_color = (.69, .69, .73)
    shading.background_type, shading.background_color = "VIEWPORT", (.016, .021, .030)
    shading.show_cavity, shading.cavity_type = True, "WORLD"
    shading.cavity_ridge_factor, shading.cavity_valley_factor = 1.0, 1.15
    camera_data = bpy.data.cameras.new("Orthographic contour inspection")
    camera = bpy.data.objects.new(camera_data.name, camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera_data.type, camera_data.ortho_scale = "ORTHO", 2.60
    # Same Ry(yaw) then Rx(pitch) rotations as the webpage. The inverse maps
    # camera axes into object space and keeps superior at the top of the image.
    for name, yaw, pitch in (("anterior-oblique", .49, .20), ("lateral", 0, .06), ("superior", 0, 1.50)):
        view = Euler((pitch, 0, 0)).to_matrix() @ Euler((0, yaw, 0)).to_matrix()
        inverse = view.transposed()
        camera.location = inverse @ Vector((0, 0, 4))
        camera.rotation_euler = inverse.to_euler()
        scene.render.filepath = str(output / (name + ".png"))
        bpy.ops.render.render(write_still=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--previews", action="store_true")
    opts = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    opts.output.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    left, right = [prepare_hemisphere(opts.source, side) for side in ("left", "right")]
    xyz = np.concatenate((left[0], right[0]))
    faces = np.concatenate((left[1], right[1] + len(left[0])))
    normals = np.concatenate((left[2], right[2]))
    sulcus = np.concatenate((left[3], right[3]))
    assert len(xyz) == 20484 and len(faces) == 40960 and faces.max() < 65536
    model = {
        "source": "FreeSurfer fsaverage5 bilateral pial surfaces and sulcal depth, via Nilearn",
        "sourceUrl": SOURCE, "generator": "Blender " + bpy.app.version_string,
        "vertexCount": len(xyz), "triangleCount": len(faces), "particleCount": COUNT,
        "reliefLimitMm": .92, "particleSeed": SEED,
        "vertices": records(xyz, normals, sulcus),
        "triangles": base64.b64encode(faces.astype("<u2").tobytes()).decode("ascii"),
        "particles": sample(xyz, faces, normals, sulcus),
    }
    (opts.output / "model.json").write_text(json.dumps(model, separators=(",", ":")), encoding="utf-8")
    print(f"{len(xyz)} vertices, {len(faces)} faces, {COUNT} baked particles", flush=True)
    if opts.previews:
        render_previews(opts.output)


if __name__ == "__main__":
    main()
