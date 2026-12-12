"""Build canvas-space Recipe A portrait meshes from cropped export textures."""
import argparse
import json
import math
from pathlib import Path
import tempfile

import cv2
import numpy as np
from PIL import Image

if __package__:
    from .portrait_hd import validate_hd_parts
else:
    from portrait_hd import validate_hd_parts


SCHEMA = "l2d_mesh_rig/2.0"
MOTION = dict(mouse_follow=True, auto_breath=True, auto_blink=True, speaking=False,
              head_yaw_max=22., head_pitch_max=16., head_roll_max=14., face_3d_depth=1.,
              waist_wave_enabled=True, waist_wave_amp=.85, waist_wave_speed=1.25,
              waist_counter_ratio=1.0, bust_bounce=.45, cloth_sway=1., hair_sway=1.15,
              wind_strength=.18, wind_angle_deg=15., active_expression="calm")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def atomic_bytes(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        tmp = Path(stream.name)
    try:
        tmp.write_bytes(data)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def write_json(path, data):
    atomic_bytes(path, (json.dumps(data, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8"))


def skeleton(rig, parts):
    anchors = rig["anchors"]
    body_anchor, neck, head = (np.array(anchors[key], float) for key in ("body_pivot", "neck_pivot", "head_pivot"))
    x, y, w, h = parts.get("body_torso", {}).get("bounds", [0, 0, *rig["canvas"]])
    bottom_y = float(y + h)
    neck_y = float(neck[1])
    span = max(1., bottom_y - neck_y)
    apron = parts.get("apron_front")
    if apron is not None:
        waist_y = float(apron["bounds"][1] + 0.08 * apron["bounds"][3])
    else:
        waist_y = neck_y + 0.21 * span
    waist_y = float(np.clip(waist_y, neck_y + 0.14 * span, neck_y + 0.45 * span))
    if waist_y + 0.12 * span <= body_anchor[1] <= waist_y + 0.22 * span:
        hip_y = float(body_anchor[1])
    else:
        hip_y = waist_y + 0.153 * span
    chest_y = neck_y + 0.48 * (waist_y - neck_y)
    knee_y = hip_y + 0.47 * (bottom_y - hip_y)
    hip_x = float(body_anchor[0])
    waist_x = 0.65 * hip_x + 0.35 * float(neck[0])
    chest_x = 0.35 * hip_x + 0.65 * float(neck[0])
    bottom = np.array([hip_x, bottom_y], float)
    knee = np.array([hip_x, knee_y], float)
    hip = np.array([hip_x, hip_y], float)
    waist = np.array([waist_x, waist_y], float)
    chest = np.array([chest_x, chest_y], float)
    crown = min((parts[key]["bounds"][1] for key in ("face_base", "hair_bangs") if key in parts),
                default=head[1] - .12*h)
    bones, chains = {}, []
    bindings = {"body_torso": ["Root", "Hip", "Waist", "Chest", "Neck", "Bust_L", "Bust_R"]}
    tuning = {p["id"]: p for p in rig.get("physics", [])}

    def add(name, parent, start, end, radius, role, chain=None, index=0, falloff=2.6):
        bones[name] = dict(id=name, parent=parent, head=list(start), tail=list(end),
                           radius=max(float(radius), 1.), falloff=float(falloff), role=role, custom=False,
                           chain_id=chain, chain_index=index)

    add("Root", None, bottom, knee, .22*w, "root")
    for name, parent, start, end, rad, foff in [
        ("Hip", "Root", hip, waist, .30*w, 2.4),
        ("Waist", "Hip", waist, chest, .23*w, 2.6),
        ("Chest", "Waist", chest, neck, .24*w, 2.6),
        ("Neck", "Chest", neck, head, .14*w, 2.8),
        ("Head", "Neck", head, [head[0], crown], .18*w, 2.6),
    ]:
        add(name, parent, start, end, rad, "spine", falloff=foff)

    for side, sign in [("L", 1), ("R", -1)]:
        arm = "arm_" + side
        if arm in parts:
            pivot = parts[arm]["pivot"]
            ax, ay, aw, ah = parts[arm]["bounds"]
            sign = 1 if pivot[0] >= neck[0] else -1
            shoulder = "Shoulder_" + side
            add(shoulder, "Chest", neck, pivot, .20*aw, "shoulder")
            add("Arm_" + side, shoulder, pivot, [ax + aw/2, ay + ah], .30*aw, "arm")
            bindings[arm] = ["Chest", shoulder, "Arm_" + side]
        bust = np.array([chest_x + sign*.16*w, chest_y + .04*(waist_y - neck_y)], float)
        add("Bust_" + side, "Chest", bust, bust + [sign*.04*w, .04*w], .11*w, "bust", falloff=3.2)

    def chain(part, key, names, parent, start, end, radius, role, points_override=None):
        points = points_override if points_override is not None else np.linspace(start, end, len(names)+1)
        for i, name in enumerate(names):
            add(name, names[i-1] if i else parent, points[i], points[i+1], radius, role, key, i)
        params = tuning.get(part, {})
        chains.append(dict(id=key, label=key, bone_ids=names, stiffness=params.get("stiffness", 35.),
                           damping=params.get("damping", 4.), reaction=params.get("reaction", 1.),
                           max_angle_deg=math.degrees(params.get("max_angle", .35)),
                           gravity_bias=.15, wind_scale=.65 if role == "cloth_chain" else 1.))
        bindings.setdefault(part, [] if role == "earring" else [parent]).extend(names)

    for side, fraction in [("L", .25), ("R", .75)]:
        if "back_hair" in parts:
            bx, by, bw, bh = parts["back_hair"]["bounds"]
            px = bx + fraction*bw
            pts = np.linspace([(px+head[0])/2, head[1]], [px, by+bh], 5)
            # Fit left/right back-hair chain joints to actual opaque hair silhouette centroids per slice
            bh_file = parts["back_hair"].get("_alpha")
            if bh_file is not None:
                mid_x = int(round(head[0] - bx))
                ys_bins = np.linspace(max(0, int(head[1] - by)), bh, 5)
                fitted = [[(px + head[0]) / 2, head[1]]]
                for k in range(1, 5):
                    y0 = int(ys_bins[k - 1])
                    y1 = max(y0 + 1, int(ys_bins[k]))
                    sl = bh_file[y0:y1, :mid_x] if side == "L" else bh_file[y0:y1, mid_x:]
                    ys_s, xs_s = np.nonzero(sl > 40)
                    if len(xs_s) > 40:
                        cx = bx + (float(xs_s.mean()) if side == "L" else mid_x + float(xs_s.mean()))
                        cy = by + y0 + float(ys_s.mean())
                        fitted.append([cx, cy])
                    else:
                        fitted.append(list(pts[k]))
                pts = np.array(fitted, float)
            chain("back_hair", "back_hair_"+side, [f"BackHair_{side}{i}" for i in range(4)],
                  "Head", pts[0], pts[-1], .15*bw, "hair_chain", points_override=pts)
    for part, prefix, count, parent, role in [
        ("hair_side_L", "SideHair_L", 3, "Head", "hair_chain"),
        ("hair_side_R", "SideHair_R", 3, "Head", "hair_chain"),
        ("hair_bangs", "Bangs_", 2, "Head", "hair_chain"),
        ("apron_front", "Apron_", 3, "Hip", "cloth_chain"),
        ("earring_L", "Earring_L", 1, "Head", "earring"),
        ("earring_R", "Earring_R", 1, "Head", "earring"),
    ]:
        if part in parts:
            bx, by, bw, bh = parts[part]["bounds"]
            if part == "apron_front":
                start = [bx+bw/2, by + bh*0.18]
            elif part == "hair_bangs":
                start = [bx+bw/2, by + bh*0.42]
            else:
                start = parts[part]["pivot"]
            names = [prefix] if count == 1 else [prefix+str(i) for i in range(count)]
            chain(part, part, names, parent, start, [bx+bw/2, by+bh], .24*bw, role)
    return bones, chains, bindings


def geometry(part, export):
    x, y, w, h = part["bounds"]
    name = part["id"]
    nx, ny = part.get("mesh", [1, 1])
    mx, my = {"arm_L": (6, 10), "arm_R": (6, 8), "face_base": (8, 8)}.get(name, (1, 1))
    nx, ny = max(mx, nx), max(my, ny)
    if name.startswith(("eye_", "brow_", "earring_")) or name in ("hairpin_crescent", "mouth"):
        nx, ny = 1, 1
    cells = []
    if nx > 1 or ny > 1:
        path = (export / part["file"]).resolve()
        if not path.is_relative_to(export):
            raise ValueError("Texture outside export directory")
        with Image.open(path) as image:
            if image.size != (w, h):
                raise ValueError(f"{name}: texture dimensions differ from bounds")
            alpha = np.asarray(image.convert("RGBA").getchannel("A"))
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (14, 14))
        mask = cv2.dilate((alpha > 8).astype(np.uint8), kernel)
        for j in range(ny):
            for i in range(nx):
                region = mask[j*h//ny:math.ceil((j+1)*h/ny), i*w//nx:math.ceil((i+1)*w/nx)]
                if region.any():
                    cells.append((i, j))
    if not cells:
        cells, nx, ny = [(0, 0)], 1, 1
    indices, vertices, uvs, triangles = {}, [], [], []
    for i, j in cells:
        quad = []
        for gx, gy in [(i, j), (i+1, j), (i+1, j+1), (i, j+1)]:
            if (gx, gy) not in indices:
                indices[gx, gy] = len(indices)
                u, v = gx/nx, gy/ny
                vertices.extend([x + u*w, y + v*h])
                uvs.extend([u, v])
            quad.append(indices[gx, gy])
        a, b, c, d = quad
        triangles.extend([a, b, c, a, c, d])
    return dict(vertices=vertices, uvs=uvs, triangles=triangles)


def skin(mesh, ids, bones, part):
    points = np.asarray(mesh["vertices"]).reshape(-1, 2)
    scores = np.empty((len(points), len(ids)))
    for k, name in enumerate(ids):
        bone = bones[name]
        start = np.array(bone["head"])
        axis = np.array(bone["tail"]) - start
        t = np.clip(((points-start) @ axis) / max(axis @ axis, 1e-12), 0, 1)
        dist = np.linalg.norm(points-start-t[:, None]*axis, axis=1)
        scores[:, k] = 1 / ((dist/bone["radius"])**bone["falloff"] + .02)
    pid = part["id"]
    if pid == "back_hair":
        # Lock upper skull-root of back hair firmly to Head, fading smoothly over first chain link
        depth = points[:, 1] - bones["Head"]["head"][1] - 40
        fade = np.clip(1-depth/max(1., .22*part["bounds"][3]), 0, 1)
        scores[:, 0] += 10*fade**2*scores[:, 1:].sum(axis=1)
    elif pid == "hair_bangs":
        # Lock upper crown (top 40% of bangs) firmly to Head so hair crown never detaches from skull
        by, bh = part["bounds"][1], max(1., part["bounds"][3])
        fade = np.clip(1 - (points[:, 1] - (by + .36*bh)) / (.28*bh), 0, 1)
        scores[:, 0] += 14*fade**2*scores[:, 1:].sum(axis=1)
    elif pid in ("hair_side_L", "hair_side_R"):
        # Lock upper temple roots firmly to Head so side locks pivot organically from the temples
        by, bh = part["bounds"][1], max(1., part["bounds"][3])
        fade = np.clip(1 - (points[:, 1] - (by + .22*bh)) / (.24*bh), 0, 1)
        scores[:, 0] += 12*fade**2*scores[:, 1:].sum(axis=1)
    elif pid == "apron_front":
        # Lock waist belt (top 20%) firmly to Waist so apron stays welded to waistline
        by, bh = part["bounds"][1], max(1., part["bounds"][3])
        fade = np.clip(1 - (points[:, 1] - (by + .18*bh)) / (.22*bh), 0, 1)
        scores[:, 0] += 12*fade**2*scores[:, 1:].sum(axis=1)
    elif pid == "body_torso":
        # Ground heels/shins firmly to Root so feet never slide during contrapposto hip sway;
        # weld upper neck cleanly to Neck so collar-to-head transitions stay seamless.
        if "Root" in ids and "Hip" in ids:
            r_idx = ids.index("Root")
            hip_y = float(bones["Hip"]["head"][1])
            knee_y = float(bones["Root"]["tail"][1])
            bottom_y = float(bones["Root"]["head"][1])
            y_start = hip_y + 0.28 * max(1., knee_y - hip_y)
            fade_r = np.clip((points[:, 1] - y_start) / max(1., bottom_y - y_start), 0, 1)
            others = scores.sum(axis=1) - scores[:, r_idx]
            scores[:, r_idx] += 24 * fade_r**2 * others
        if "Neck" in ids:
            n_idx = ids.index("Neck")
            neck_y = float(bones["Neck"]["head"][1])
            fade_n = np.clip((neck_y + 28. - points[:, 1]) / 90., 0, 1)
            others = scores.sum(axis=1) - scores[:, n_idx]
            scores[:, n_idx] += 14 * fade_n**2 * others
        # Confine Bust_L/Bust_R weights cleanly to the bust region (never bleed into collarbone or waist)
        if "Chest" in ids and "Waist" in ids and "Neck" in ids:
            neck_y = float(bones["Neck"]["head"][1])
            waist_y = float(bones["Waist"]["head"][1])
            bust_top = neck_y + 0.24 * (waist_y - neck_y)
            bust_bot = waist_y - 0.14 * (waist_y - neck_y)
            bust_env = (np.clip((points[:, 1] - bust_top) / 55., 0, 1)
                        * np.clip((bust_bot - points[:, 1]) / 55., 0, 1))
            for bname in ("Bust_L", "Bust_R"):
                if bname in ids:
                    scores[:, ids.index(bname)] *= bust_env
    indices = np.argsort(-scores, axis=1, kind="stable")[:, :4]
    weights = np.take_along_axis(scores, indices, axis=1)
    weights /= weights.sum(axis=1, keepdims=True)
    pad = ((0, 0), (0, 4-indices.shape[1]))
    mesh.update(bone_ids=ids, skin_indices=np.pad(indices, pad).ravel().tolist(),
                skin_weights=np.pad(weights, pad).ravel().tolist())


def build_mesh_rig(task_dir, *, write=True):
    """Build default geometry and bindings. Preview callers leave tuned files untouched."""
    task = Path(task_dir).resolve()
    export = (task / "export").resolve()
    if not export.is_relative_to(task):
        raise ValueError("Export outside task")
    rig = read_json(export / "rig.json")
    if rig.get("schema") != "l2d_rig/1.0":
        raise ValueError("Expected Recipe A rig version 1.0")
    parts = {p["id"]: p for p in rig["parts"]}
    if "back_hair" in parts:
        bh_path = (export / parts["back_hair"]["file"]).resolve()
        if bh_path.is_file() and bh_path.is_relative_to(export):
            with Image.open(bh_path) as im:
                parts["back_hair"]["_alpha"] = np.asarray(im.convert("RGBA").getchannel("A"))
    bones, chains, bindings = skeleton(rig, parts)
    for p in parts.values():
        p.pop("_alpha", None)
    mesh_dims = {name: part.get("mesh", [1, 1]) for name, part in parts.items()}
    for name, part in parts.items():
        if "hd_file" in part or "hd_variants" in part:
            validate_hd_parts(part, export)
        face = name.startswith(("eye_", "brow_")) or name in ("mouth", "face_base", "hairpin_crescent")
        mesh = geometry(part, export)
        skin(mesh, bindings.get(name, ["Head" if face or part.get("parent") == "head" else "Chest"]), bones, part)
        mesh["deform_mode"] = "face_cage" if face else "lbs"
        part.update(mesh=mesh, visible=True, locked=False)
    slot_groups = rig.get("slot_groups")
    if isinstance(slot_groups, list) and slot_groups:
        built_groups = []
        active_slots = dict(rig.get("active_slots") or {})
        for group in slot_groups:
            g_copy = json.loads(json.dumps(group))
            active_slots.setdefault(g_copy["id"], g_copy.get("default_option", g_copy["options"][0]["id"]))
            for opt in g_copy.get("options", []):
                for pid, ov in opt.get("parts", {}).items():
                    if pid in parts and ov.get("file") and ov.get("bounds"):
                        base = parts[pid]
                        ov_part = dict(base)
                        ov_part["mesh"] = mesh_dims.get(pid, [1, 1])
                        ov_part["file"] = ov["file"]
                        ov_part["bounds"] = ov["bounds"]
                        ov_part["pivot"] = ov.get("pivot", base["pivot"])
                        ov_mesh = geometry(ov_part, export)
                        bones_for_ov = bones
                        if pid in ("arm_L", "arm_R"):
                            side = pid[-1]
                            arm_bone_id = "Arm_" + side
                            if arm_bone_id in bones:
                                bones_for_ov = {k: dict(v) for k, v in bones.items()}
                                ox, oy, ow, oh = ov_part["bounds"]
                                bones_for_ov[arm_bone_id]["head"] = list(ov_part["pivot"])
                                bones_for_ov[arm_bone_id]["tail"] = [ox + ow / 2.0, oy + oh * 0.90]
                                bones_for_ov[arm_bone_id]["radius"] = max(float(0.32 * ow), 1.0)
                        bind_ids = bindings.get(pid, base["mesh"]["bone_ids"])
                        skin(ov_mesh, bind_ids, bones_for_ov, ov_part)
                        ov_mesh["deform_mode"] = base["mesh"]["deform_mode"]
                        ov["mesh"] = ov_mesh
            built_groups.append(g_copy)
        rig["slot_groups"] = built_groups
        rig["active_slots"] = active_slots
    w, h = rig["canvas"]
    x, y, bw, bh = parts.get("face_base", {}).get("bounds", [*rig["anchors"]["head_pivot"], 0, 0])
    rig.setdefault("framing", {}).setdefault("face_closeup", dict(zoom=3.4, focus=[(x+bw/2)/w, (y+bh/2)/h]))
    rig.update(schema=SCHEMA, bones=list(bones.values()), physics_chains=chains, motion_params=MOTION.copy())
    if write:
        write_json(export / "mesh_rig.json", rig)
    return rig


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task-dir", required=True, type=Path)
    args = parser.parse_args()
    result = build_mesh_rig(args.task_dir)
    print(f"Built {len(result['parts'])} meshes and {len(result['bones'])} bones in {args.task_dir / 'export/mesh_rig.json'}")
