"""Render original fictional test characters from the CC0 MakeHuman hm08 mesh.

Usage is in README.md. This deliberately uses geometry and procedural materials
only. No human photographs, head scans, skin textures or personal data are read.
"""
import hashlib
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

BASE_HASH = "8e761e6624b8f54536409135d1636da63b32486a90d4897f84e121d144f6fb4c"
ASSETS = Path(sys.argv[sys.argv.index("--") + 1])
OUT = Path(__file__).resolve().parent
base = (ASSETS / "base.obj").read_bytes()
if hashlib.sha256(base).hexdigest() != BASE_HASH:
    raise ValueError("Unexpected MakeHuman hm08 source mesh")

older = (ASSETS / "older.target").read_bytes()
if hashlib.sha256(older).hexdigest() != "36dc5a3a135ded33885e814806b0e3668ca5bf44bddcebdee48ae75ae68bc3d3":
    raise ValueError("Unexpected MakeHuman character morph")
deltas = {}
for line in older.decode().splitlines():
    fields = line.split()
    if fields and fields[0].isdecimal():
        deltas[int(fields[0])] = tuple(map(float, fields[1:]))
eye_vertices = {"joint-l-eye": set(), "joint-r-eye": set()}
vertices = []
faces = []
group = ""
for line in base.decode().splitlines():
    fields = line.split()
    if line.startswith("v "):
        vertices.append(tuple(map(float, fields[1:])))
    elif line.startswith("g "):
        group = fields[1]
    elif group in eye_vertices and line.startswith("f "):
        eye_vertices[group].update(int(v.split("/")[0]) - 1 for v in fields[1:])
    elif group == "body" and line.startswith("f "):
        face = [int(v.split("/")[0]) - 1 for v in fields[1:]]
        if min(vertices[v][1] for v in face) > 4.8:
            faces.append(face)

def bell(x, center, width):
    return math.exp(-((x - center) / width) ** 2)


def mix(color, other, weight):
    return tuple(a * (1 - weight) + b * weight for a, b in zip(color, other))


def shape(index, second):
    x, height, depth = vertices[index]
    if second:
        dx, dh, dd = deltas.get(index, (0, 0, 0))
        x, height, depth = x + dx, height + dh, depth + dd
        # Bring the older character to the same camera mark.
        height += 0.63
        depth += 0.15
        x *= 1.14 + 0.15 * bell(height, 6.40, 0.45)
        depth += 0.19 * bell(x, 0, 0.25) * bell(height, 6.97, 0.2)
        height += 0.08 * bell(abs(x), 0.36, 0.32) * bell(height, 7.28, 0.21)
    return (x, -depth, height)


def material(name, color):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, 1)
    return mat


def sphere(label, pos, radii, color):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=40, ring_count=24, location=pos)
    obj = bpy.context.object
    obj.name, obj.scale = label, radii
    obj.data.materials.append(material(label, color))
    for poly in obj.data.polygons:
        poly.use_smooth = True


def glasses_rims(eyes):
    # Two rounded-square rims and bridge, built from curves rather than a texture.
    frame = material("umber acetate", (0.012, 0.008, 0.006))

    def tube(points, closed):
        curve = bpy.data.curves.new("frame", "CURVE")
        curve.dimensions, curve.bevel_depth, curve.bevel_resolution = "3D", 0.027, 4
        line = curve.splines.new("POLY")
        line.points.add(len(points) - 1)
        for item, pt in zip(line.points, points):
            item.co = (*pt, 1)
        line.use_cyclic_u = closed
        obj = bpy.data.objects.new("frame", curve)
        bpy.context.collection.objects.link(obj)
        curve.materials.append(frame)

    for x, y, z in eyes:
        outline = []
        for i in range(64):
            t = math.tau * i / 64
            c, s = math.cos(t), math.sin(t)
            dx = math.copysign(abs(c) ** 0.62 * 0.25, c)
            dz = math.copysign(abs(s) ** 0.62 * 0.155, s)
            outline.append((x + dx, y - 0.29 + abs(x + dx) * 0.13, z + dz))
        tube(outline, True)
    _, y, z = eyes[0]
    tube([(-0.086, y - 0.268, z + 0.04), (0, y - 0.279, z + 0.066),
          (0.086, y - 0.268, z + 0.04)], False)


def portrait(second):
    indices = sorted(set(i for face in faces for i in face))
    compact = {i: j for j, i in enumerate(indices)}
    points = [vertices[i] for i in indices]
    mesh = bpy.data.meshes.new("character")
    mesh.from_pydata([shape(i, second) for i in indices], [], [[compact[i] for i in f] for f in faces])
    obj = bpy.data.objects.new("fictional bust", mesh)
    bpy.context.collection.objects.link(obj)
    skin = (0.48, 0.245, 0.164) if not second else (0.235, 0.116, 0.074)
    hair = (0.042, 0.019, 0.009) if not second else (0.013, 0.009, 0.007)
    colors = mesh.color_attributes.new(name="Paint", type="FLOAT_COLOR", domain="POINT")
    for i, (x, h, d) in enumerate(points):
        color = skin
        if d > 0.5:
            color = mix(color, (0.35, 0.091, 0.082),
                        0.9 * bell(h, 6.63 + 0.02 * math.cos(17 * x), 0.065) * bell(x, 0, 0.23))
            brow = 7.495 + (0.055 if second else 0.09) * bell(abs(x), 0.36, 0.16)
            color = mix(color, hair, 0.99 * bell(h, brow, 0.038 if not second else 0.053)
                        * bell(abs(x), 0.33, 0.21))
            if second:
                # A full beard, moustache and strong brows are procedural pigments on this mesh.
                beard_top = 6.60 + 0.27 * abs(x) + 0.23 * min(1, abs(x) / 0.65) ** 3
                beard = min(1, max(0, (beard_top - h) / 0.09)) * min(1, max(0, (h - 5.95) / 0.18))
                lip = bell(h, 6.63, 0.065) * bell(x, 0, 0.22)
                moustache = bell(h, 6.75 - 0.12 * abs(x), 0.055) * bell(x, 0, 0.27)
                color = mix(color, (0.035, 0.025, 0.021), min(0.96, beard * (1 - lip) + moustache))
        hairline = (8.15 if second else 7.91) - 0.28 * abs(x) - max(0, 0.91 - d) * 1.75
        if h > hairline:
            color = hair
        if h < 5.76 - 0.35 * bell(x, 0, 0.47):
            color = (0.06, 0.13, 0.19) if not second else (0.25, 0.085, 0.046)
        colors.data[i].color = (*color, 1)
    mat = material("procedural skin and hair", skin)
    mat.use_nodes = True
    paint = mat.node_tree.nodes.new("ShaderNodeVertexColor")
    paint.layer_name = "Paint"
    mat.node_tree.links.new(paint.outputs["Color"], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
    mesh.materials.append(mat)
    for poly in mesh.polygons:
        poly.use_smooth = True
    eyes = []
    for joint in eye_vertices.values():
        ex, ey, ez = (sum(values) / len(joint) for values in zip(*(shape(i, second) for i in joint)))
        eyes.append((ex, ey, ez))
        sphere("eye", (ex, ey, ez), (0.147, 0.155, 0.141), (0.84, 0.79, 0.73))
        sphere("iris", (ex, ey - 0.146, ez), (0.058, 0.014, 0.058), (0.068, 0.041, 0.019))
        sphere("pupil", (ex, ey - 0.158, ez), (0.029, 0.007, 0.029), (0.006, 0.005, 0.004))
    if second:
        glasses_rims(eyes)


def face_towards(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()


def render(label, second=False, shift=0, yaw=0, light_shift=0):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    portrait(second)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 24
    scene.cycles.use_denoising = False
    scene.cycles.seed = 137
    scene.render.image_settings.color_mode = "RGB"
    scene.render.resolution_x = scene.render.resolution_y = 320
    scene.render.resolution_percentage = 100
    scene.world = bpy.data.worlds.new("studio")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.28, 0.33, 0.37, 1)
    camera_target = Vector((shift, -0.75, 7.25))
    position = camera_target + Vector((8 * math.sin(yaw), -8 * math.cos(yaw), 0.02))
    bpy.ops.object.camera_add(location=position)
    camera = bpy.context.object
    face_towards(camera, camera_target)
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 3.25
    scene.camera = camera
    for location, power, size in [
        ((-3.1 + light_shift, -4.5, 10), 470, 3.3),
        ((3.3, -2.6, 7.2), 135, 4.2),
        ((0.8, 3.5, 8.9), 350, 2.4),
    ]:
        bpy.ops.object.light_add(type="AREA", location=location)
        lamp = bpy.context.object
        lamp.data.energy, lamp.data.shape, lamp.data.size = power, "DISK", size
        face_towards(lamp, (0, -0.6, 7.1))
    output = OUT / (label + ".png")
    scene.render.filepath = str(output)
    bpy.ops.render.render(write_still=True)
    # Blender stores render times in text chunks. Keep image and color data only.
    data = output.read_bytes()
    image = bytearray(data[:8])
    position = 8
    while position < len(data):
        tag = data[position + 4:position + 8]
        end = position + 12 + int.from_bytes(data[position:position + 4], "big")
        if tag in {b"IHDR", b"PLTE", b"IDAT", b"IEND", b"iCCP", b"sRGB", b"gAMA", b"cHRM"}:
            image.extend(data[position:end])
        position = end
    output.write_bytes(image)


render("a-front")
render("a-selfie", yaw=0.065, light_shift=0.35)
render("a-left", shift=0.64, yaw=0.12, light_shift=0.45)
render("a-right", shift=-0.64, yaw=-0.12, light_shift=-0.35)
render("b-front", second=True)
render("b-selfie", second=True, yaw=0.065, light_shift=0.35)
