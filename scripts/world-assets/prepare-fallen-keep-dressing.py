"""Fit the CC0 Kenney demolished ballista; preserve the source and open scene."""
import bpy
import hashlib
import json
from pathlib import Path
import zipfile
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parents[2]
LOCAL = ROOT / 'authoring/local/fallen-keep'
archive_path = LOCAL / 'source/kenney_castle-kit.zip'
assert hashlib.sha256(archive_path.read_bytes()).hexdigest() == '921f3f73927bb23106cae34bc21d5ab4b033a9fc120475e96f714a406e3169df'
source_name = 'Models/GLB format/siege-ballista-demolished.glb'
with zipfile.ZipFile(archive_path) as archive:
    for name in [source_name, 'Models/GLB format/Textures/colormap.png']:
        archive.extract(name, LOCAL / 'source/kenney')

previous_scene = bpy.context.window.scene
scene = bpy.data.scenes.new('FallenKeep_Dressing_Source')
bpy.context.window.scene = scene
scene.unit_settings.system = 'METRIC'
try:
    bpy.ops.import_scene.gltf(filepath=str(LOCAL / 'source/kenney' / source_name))
    meshes = [obj for obj in scene.objects if obj.type == 'MESH']
    bpy.context.view_layer.update()
    points = [obj.matrix_world @ Vector(corner) for obj in meshes for corner in obj.bound_box]
    minimum = Vector([min(p[i] for p in points) for i in range(3)])
    maximum = Vector([max(p[i] for p in points) for i in range(3)])
    scale = 2.6 / max(maximum.x - minimum.x, maximum.y - minimum.y)
    center = Vector(((minimum.x + maximum.x) / 2, (minimum.y + maximum.y) / 2, minimum.z))
    transform = Matrix.Scale(scale, 4) @ Matrix.Translation(-center)
    for obj in meshes:
        world = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_world = transform @ world
    bpy.ops.object.select_all(action='DESELECT')
    for obj in meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    output = ROOT / 'public/assets/world/shared/models/fallen-keep-ballista.glb'
    bpy.ops.export_scene.gltf(filepath=str(output), export_format='GLB', use_selection=True, use_active_scene=True, export_yup=True)
    bpy.data.libraries.write(str(LOCAL / 'fallen-keep-dressing.blend'), {scene}, fake_user=True, compress=True)
    result = {'source': source_name, 'output': str(output), 'footprint': [2.6, 2.6], 'sha256': hashlib.sha256(output.read_bytes()).hexdigest()}
    (LOCAL / 'dressing-build-report.json').write_text(json.dumps(result, indent=2) + '\n')
finally:
    bpy.context.window.scene = previous_scene
