"""Seed editable Recipe B skeletons and animation tracks from their export specs."""
import argparse
import math
import ntpath
from pathlib import Path, PureWindowsPath

if __package__:
    from .mesh_builder import read_json, write_json
else:
    from mesh_builder import read_json, write_json


SCHEMA = "l2d_rig_project/1.0"
def keyframes(pairs, ease="smooth"):
    return [dict(t=t, v=v.copy() if isinstance(v, list) else v, ease=ease) for t, v in pairs]


def seed_clips(asset_id, bones):
    body = "Body" if "Body" in bones else next(iter(bones))
    track = keyframes([(0, [0, 0]), (1, [0, 10]), (2, [0, 0])])
    return {"idle": dict(name="idle", fps=24, duration=2, loop=True, tracks={body: {"position": track}})}


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def vector(value, size):
    return isinstance(value, list) and len(value) == size and all(map(finite, value))


def valid_name(name):
    return (isinstance(name, str) and bool(name.strip()) and name == name.strip()
            and not any(c in './:\\@%"<>|?*[]' or ord(c) < 32 for c in name)
            and not (ntpath.isreserved(name) if hasattr(ntpath, "isreserved") else PureWindowsPath(name).is_reserved()))


def validate_part_mesh(mesh, known):
    if not isinstance(mesh, dict) or mesh.get("deform_mode") != "lbs":
        raise ValueError("Expected weighted mesh")
    v, uv, tri, ids, idx, weights = (mesh.get(k) for k in
        ("vertices", "uvs", "triangles", "bone_ids", "skin_indices", "skin_weights"))
    if not all(isinstance(a, list) for a in (v, uv, tri, ids, idx, weights)):
        raise ValueError("Missing mesh buffers")
    n = len(v) // 2
    if (n < 3 or len(v) != 2*n or len(uv) != len(v) or not all(map(finite, v+uv))
            or not ids or not all(isinstance(i, str) and i in known for i in ids) or len(set(ids)) != len(ids)
            or not tri or len(tri)%3 or not all(type(i) is int and 0 <= i < n for i in tri)
            or len(idx) != 4*n or len(weights) != 4*n
            or not all(type(i) is int and 0 <= i < len(ids) for i in idx)
            or not all(finite(w) and 0 <= w <= 1 for w in weights)
            or any(abs(sum(weights[j:j+4])-1) > .0001 for j in range(0,len(weights),4))):
        raise ValueError("Invalid mesh topology or skin weights")


def validate_rig_project(project):
    if not isinstance(project, dict) or project.get("schema") != SCHEMA:
        raise ValueError("Expected " + SCHEMA)
    if not valid_name(project.get("asset_id")):
        raise ValueError("Invalid asset_id")
    if (not vector(project.get("canvas_size"), 2) or min(project["canvas_size"]) <= 0
            or not vector(project.get("root_canvas"), 2) or not finite(project.get("default_scale"))
            or project["default_scale"] <= 0):
        raise ValueError("Invalid canvas or default scale")
    known = set()
    if not isinstance(project.get("bones"), list) or not project["bones"]:
        raise ValueError("Missing bones")
    for bone in project["bones"]:
        if (not isinstance(bone, dict) or not valid_name(bone.get("id")) or bone["id"] in known
                or bone.get("parent") not in ("", *known)
                or not all(vector(bone.get(k), 2) for k in ("pivot_canvas", "tip_canvas", "local_pos", "local_scale"))
                or 0 in bone["local_scale"]
                or not all(finite(bone.get(k)) for k in ("length", "local_rot_deg", "rest_angle_deg"))
                or not all(type(bone.get(k)) is bool for k in ("helper", "custom"))):
            raise ValueError("Invalid bone geometry or hierarchy")
        known.add(bone["id"])
    if not isinstance(project.get("parts"), list):
        raise ValueError("Expected parts array")
    part_ids = set()
    for part in project["parts"]:
        if (not isinstance(part, dict) or not valid_name(part.get("id")) or part["id"] in part_ids
                or part.get("bone_id") not in known or type(part.get("z_index")) is not int
                or not -4096 <= part["z_index"] <= 4096
                or not all(type(part.get(k)) is bool for k in ("visible", "locked"))
                or not all(vector(part.get(k), 4) and min(part[k][2:]) > 0 for k in ("bounds_canvas", "bounds_in_root"))):
            raise ValueError("Invalid part geometry or binding")
        mesh = part.get("mesh")
        if mesh is not None:
            validate_part_mesh(mesh, known)
        file = part.get("file")
        if (not isinstance(file, str) or not file.startswith("parts/") or not file.lower().endswith(".png")
                or not valid_name(file[6:-4].replace(".", "_"))):
            raise ValueError("Expected parts/<filename>.png")
        part_ids.add(part["id"])
    if not isinstance(project.get("clips"), dict):
        raise ValueError("Expected clips object")
    for name, clip in project["clips"].items():
        if (not valid_name(name) or name == "RESET" or not isinstance(clip, dict) or clip.get("name") != name
                or not all(finite(clip.get(k)) and clip[k] > 0 for k in ("duration", "fps"))
                or type(clip.get("loop")) is not bool or not isinstance(clip.get("tracks"), dict)):
            raise ValueError(f"Invalid clip {name}")
        for bone, tracks in clip["tracks"].items():
            if bone not in known or not isinstance(tracks, dict) or tracks.keys() - {"position", "rotation", "stretch"}:
                raise ValueError(f"Invalid track in {name}")
            for prop, keys in tracks.items():
                if not isinstance(keys, list):
                    raise ValueError("Expected keyframe array")
                previous = -1
                for key in keys:
                    if (not isinstance(key, dict) or not finite(key.get("t"))
                            or not 0 <= key["t"] <= clip["duration"] or previous >= key["t"]
                            or key.get("ease") not in ("smooth", "linear", "ease_in", "ease_out", "step")
                            or (prop == "stretch" and not (finite(key.get("v")) and .1 <= key["v"] <= 4))
                            or not (vector(key.get("v"), 2) if prop == "position" else finite(key.get("v")))):
                        raise ValueError(f"Invalid keyframe in {name}/{bone}/{prop}")
                    previous = key["t"]


def build_rig_project(task_dir):
    export = Path(task_dir) / "export"
    spec = read_json(export / "skeleton_spec.json")
    bones = spec["bones"]
    if not bones:
        raise ValueError("Missing bones")
    shared = {(b["parent"], b.get("part_id")) for b in bones if b.get("part_id")}
    for bone in bones:
        bone.setdefault("local_scale", [1, 1])
        bone.setdefault("local_rot_deg", 0)
        transformed = bone["local_scale"] != [1, 1] or abs(bone["local_rot_deg"]) > .01
        bone.update(custom=False, helper=transformed and (bone["id"], bone.get("part_id")) in shared)
    project = {k: spec[k] for k in ("asset_id", "canvas_size", "root_canvas")}
    project.update(schema=SCHEMA, default_scale=spec.get("default_scale", 1.0), bones=bones,
                   parts=[dict(p, visible=True, locked=False) for p in spec["parts"]],
                   clips=seed_clips(spec["asset_id"], [b["id"] for b in bones]))
    validate_rig_project(project)
    write_json(export / "rig_project.json", project)
    return project


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task-dir", required=True, type=Path)
    project = build_rig_project(parser.parse_args().task_dir)
    print(f"{project['asset_id']}: {len(project['bones'])} bones, {len(project['parts'])} parts, "
          f"clips={', '.join(project['clips'])}")

