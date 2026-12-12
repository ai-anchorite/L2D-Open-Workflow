"""Read-only Recipe A inventory. Inspect files and bindings without building a rig or running the UI."""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import sys

from PIL import Image

if __package__:
    from .portrait_hd import valid_hd_size
else:
    from portrait_hd import valid_hd_size


GUIDES = ("clay", "part_seg", "depth", "normals", "metalness", "bust_landmarks")


def document(path):
    if not path.is_file():
        return "missing", {}
    try:
        data = json.loads(path.read_text("utf-8-sig"))
        if isinstance(data, dict) and isinstance(data.get("parts"), list):
            return "ok", data
    except (ValueError, OSError):
        pass
    return "invalid", {}


def image_info(root, name, expected=None, *, guide=False, master=False):
    if not isinstance(name, str) or not name:
        return {"status": "undeclared"}
    path = (root / name).resolve()
    if not path.is_relative_to(root.resolve()):
        return {"status": "invalid_path"}
    info = {"file": path.relative_to(root.resolve()).as_posix()}
    if not path.is_file():
        return dict(info, status="missing")
    try:
        with Image.open(path) as img:
            img.load()
            info.update(size=list(img.size), mode=img.mode)
            if expected and info["size"] != expected:
                return dict(info, status="size_mismatch")
            if not guide:
                if img.mode != "RGBA":
                    return dict(info, status="not_rgba")
                low, high = img.getchannel("A").getextrema()
                if high <= 16:
                    return dict(info, status="empty")
                if master and low > 0:
                    return dict(info, status="no_transparent_exterior")
    except (OSError, ValueError, Image.DecompressionBombError):
        return dict(info, status="unreadable")
    return dict(info, status="ok" if master or expected else "unverified")


def by_id(items):
    return {p["id"]: p for p in items or [] if isinstance(p, dict) and isinstance(p.get("id"), str)}


def active_parts(rig):
    # Use the same slot precedence as resolveActiveParts in skinning.ts.
    parts = by_id(rig.get("parts"))
    slots = rig.get("active_slots") or {}
    for group in rig.get("slot_groups") or []:
        options = by_id(group.get("options"))
        selected = options.get(slots.get(group["id"])) or options.get(group.get("default_option"))
        selected = selected or next(iter(options.values()), {})
        for pid, override in selected.get("parts", {}).items():
            if pid in parts:
                parts[pid] = {**parts[pid], **override}
    return parts


def mesh_info(mesh, bones):
    if not isinstance(mesh, dict):
        return {"status": "missing"}
    v, uv, tri, indices, weights, ids = (mesh.get(k) for k in
        ("vertices", "uvs", "triangles", "skin_indices", "skin_weights", "bone_ids"))
    if not all(isinstance(x, list) for x in (v, uv, tri, indices, weights, ids)):
        return {"status": "invalid"}
    count = len(v) // 2
    stats = dict(mode=mesh.get("deform_mode"), vertices=count, triangles=len(tri) // 3)
    if (count < 3 or len(v) != count * 2 or len(uv) != len(v) or not tri or len(tri) % 3
            or any(type(i) is not int or not 0 <= i < count for i in tri)
            or any(type(x) not in (int, float) or not math.isfinite(x) for x in v + uv)
            or any(not 0 <= x <= 1 for x in uv)):
        return dict(stats, status="invalid_geometry")
    if (len(indices) != 4 * count or len(weights) != 4 * count
            or any(not isinstance(b, str) or b not in bones for b in ids)
            or any(type(i) is not int or not 0 <= i < len(ids) for i in indices)
            or any(type(w) not in (int, float) or not math.isfinite(w) or w < 0 for w in weights)):
        return dict(stats, status="invalid_bindings")
    used = set()
    invalid = blended = 0
    for i in range(0, len(indices), 4):
        influence = {ids[indices[j]] for j in range(i, i + 4) if weights[j] > 0}
        used.update(influence)
        blended += len(influence) > 1
        invalid += abs(sum(weights[i:i+4]) - 1) > .0001
    return dict(stats, status="invalid_weights" if invalid else "ok", weighted_bones=sorted(used),
                blended_vertices=blended, unnormalized_vertices=invalid)


def texture(root, part, key, size, available):
    if not available:
        return {"status": "unverified"}
    if part is None:
        return {"status": "undeclared"}
    info = image_info(root, part.get(key), size)
    info["variants"] = {k: image_info(root, name, size) for k, name in (part.get("variants") or {}).items()}
    if key == "file":
        def hd(name):
            item = image_info(root, name)
            if item["status"] == "unverified" and size:
                item["status"] = "ok" if valid_hd_size(item["size"], size) else "size_mismatch"
            return item
        if "underlay_file" in part:
            info["underlay"] = image_info(root, part["underlay_file"], size)
        if "hd_file" in part:
            info["hd"] = hd(part["hd_file"])
        if "hd_variants" in part:
            info["hd_variants"] = {k: hd(name) for k, name in part["hd_variants"].items()}
    return info


def inspect_portrait(task):
    task = Path(task)
    master = image_info(task, "original_clean.png", master=True)
    canvas = master.get("size")
    guides = {key: dict(image_info(task / "stage0", key + ".png", canvas, guide=True), content="unverified")
              for key in GUIDES}
    blueprint, bp = document(task / "rig_blueprint.json")
    rig_status, rig = document(task / "export/mesh_rig.json")
    checks = bp.get("occlusion_checks")
    declaration = ("unverified" if blueprint != "ok" else "undeclared" if "occlusion_checks" not in bp
                   else "invalid" if not isinstance(checks, list) else "declared" if checks else "empty")
    source, packed = by_id(bp.get("parts")), active_parts(rig)
    bones = by_id(rig.get("bones"))
    recommendations = []
    if master["status"] != "ok":
        recommendations.append("先检查原图 original_clean.png 的透明通道和画布。")
    if blueprint != "ok":
        recommendations.append("无法读取拆图蓝图，暂时不能核对原始图层。先恢复 rig_blueprint.json。")
    if rig_status != "ok":
        recommendations.append("缺少可读取的 mesh_rig.json，暂时只能检查拆图输入。请核对工作台导出。")
    if declaration != "declared":
        recommendations.append("可在蓝图中标注刘海与额头、肩袖与躯干的前后采样点，再核对重叠和动作露缝。")
    if any(item["status"] == "size_mismatch" for item in guides.values()):
        recommendations.append("引导图尺寸不符。按母图画布重新配准，复核轮廓后再使用。")

    parts = {}
    for pid in sorted(source.keys() | packed.keys()):
        part = packed.get(pid, {})
        bounds = part.get("bounds")
        size = bounds[2:] if isinstance(bounds, list) and len(bounds) == 4 else None
        src = texture(task / "layers", source.get(pid), "source_file", canvas, blueprint == "ok")
        out = texture(task / "export", packed.get(pid), "file", size, rig_status == "ok")
        mesh = mesh_info(part.get("mesh"), bones) if rig_status == "ok" else {"status": "unverified"}
        parts[pid] = dict(source=src, packed=out, mesh=mesh)
        if "underlay" in out and out["underlay"]["status"] != "ok":
            recommendations.append(f"{pid} 的遮挡补底异常，请复核贴图是否与原部件同尺寸、同画幅。")
        for key, item in [("rest", out.get("hd")), *out.get("hd_variants", {}).items()]:
            if item and item["status"] not in ("ok", "unverified"):
                recommendations.append(f"{pid} 的高清贴图 {key} 异常，请复核实际分辨率和透明通道。")
        if pid in packed and mesh["status"] != "ok":
            recommendations.append(f"{pid} 的网格或权重异常，请核对索引、骨骼引用及逐点权重和。")
        elif mesh.get("mode") == "lbs" and mesh.get("triangles", 0) <= 2 and len(mesh["weighted_bones"]) > 1:
            recommendations.append(f"{pid} 仅有两片或更少三角形。如要弯曲，请在弯折区加密网格并重刷过渡权重。")
        for label, image in (("源图", src), ("贴图", out)):
            if image["status"] not in ("ok", "unverified", "undeclared") and not (
                    label == "源图" and source.get(pid, {}).get("optional") and image["status"] == "missing"):
                recommendations.append(f"{pid} 的{label}异常，请检查文件、透明通道和尺寸。")
            for key, variant in image.get("variants", {}).items():
                if variant["status"] not in ("ok", "unverified"):
                    recommendations.append(f"{pid} 的{label}变体 {key} 异常，请检查文件及对齐。")

    # Inspect the effective runtime textures when present, otherwise the split plan.
    basis = "packed" if rig_status == "ok" else "source"
    effective = packed if basis == "packed" else source
    files = Counter(p[basis]["file"] for p in parts.values() if "file" in p[basis])
    features = {}
    for pid in ["mouth", "arm_L", "arm_R"] + [f"eye_{s}_{k}" for s in "LR" for k in ("sclera", "iris", "lashes")]:
        info = parts.get(pid, {}).get(basis, {})
        status = info.get("status", "unverified" if blueprint != "ok" and not rig else "undeclared")
        if status == "ok" and files[info["file"]] > 1:
            status = "shared_file"
        features[pid] = {"status": status}
        if status in ("undeclared", "shared_file"):
            recommendations.append(f"未识别独立 {pid}。先核对部件命名和槽位，如与其他部位合并，再拆成独立透明层。")
        if status == "ok" and pid.endswith("_iris"):
            sclera = pid.replace("_iris", "_sclera")
            clipped = effective[pid].get("clip_to") == sclera and effective.get(sclera, {}).get("clip_children") is True
            features[pid]["sclera_clip"] = clipped
            if not clipped:
                recommendations.append(f"核对 {pid} 的 clip_to 和 {sclera} 的 clip_children，检查转动视线时虹膜是否溢出。")
        variant = "open" if pid == "mouth" else "closed" if pid.endswith("_lashes") else None
        if variant and status == "ok":
            state = info["variants"].get(variant, {}).get("status", "undeclared")
            features[pid][variant] = state
            if state == "undeclared":
                recommendations.append(f"如需独立{'张嘴' if variant == 'open' else '闭眼'}形态，可为 {pid} 补画同画布变体。")

    simple_arms = []
    for side in "LR":
        pid = f"arm_{side}"
        used = parts.get(pid, {}).get("mesh", {}).get("weighted_bones", [])
        if used and set(used) <= {"Chest", "Waist", "Root", f"Shoulder_{side}", f"Arm_{side}"}:
            simple_arms.append(pid)
    if simple_arms:
        recommendations.append("、".join(simple_arms) + " 的现有权重未关联独立肘腕骨。如需屈肘和转腕，"
                               "先检查是否另有前臂与手掌层，必要时补拆并保留关节覆盖区，再加密肘腕处网格。")

    meshes = [parts[pid]["mesh"] for pid in packed]
    summary = dict(source_parts=len(source) if blueprint == "ok" else None,
                   packed_parts=len(packed) if rig_status == "ok" else None, bones=len(bones) if rig_status == "ok" else None,
                   feature_basis=basis, dynamic_deformation="unverified")
    if meshes:
        summary.update(vertices=sum(m.get("vertices", 0) for m in meshes),
                       triangles=sum(m.get("triangles", 0) for m in meshes),
                       invalid_meshes=sum(m["status"] != "ok" for m in meshes))
    match = rig.get("canvas") == canvas if rig.get("canvas") and canvas else None
    if match is False:
        recommendations.append("导出画布与母图尺寸不一致，请复核裁切坐标及构建版本。")
    return dict(master=master, blueprint=blueprint, rig=dict(status=rig_status, canvas=rig.get("canvas"), canvas_match=match),
                stage0=guides, occlusion=dict(declaration=declaration, count=len(checks) if isinstance(checks, list) else None,
                                             verification="unverified"),
                parts=parts, features=features, summary=summary, recommendations=recommendations)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task-dir", required=True, type=Path)
    parser.add_argument("--out", type=Path, help="Write a new JSON report instead of stdout")
    args = parser.parse_args()
    if not args.task_dir.is_dir():
        parser.error("Expected a Recipe A task directory")
    data = json.dumps(inspect_portrait(args.task_dir), ensure_ascii=False, indent=2) + "\n"
    if args.out:
        try:
            with args.out.open("x", encoding="utf-8") as file:
                file.write(data)
        except OSError as exc:
            parser.error(str(exc))
    else:
        sys.stdout.buffer.write(data.encode("utf-8"))


if __name__ == "__main__":
    main()
