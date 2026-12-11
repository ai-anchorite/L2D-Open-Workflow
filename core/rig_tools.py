#!/usr/bin/env python3
"""Recipe B 2D skeletal rig preparation, auto-splitting, B01 joint-overlap QA, and skeleton_spec.json exporter."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

from qa_verify import detect_bg_slivers, make_checkerboard
from wash_helper import defringe_rgba


def clean_rgba_layer(src: Path, dst: Path, min_sliver_area: int = 24, do_defringe: bool = True) -> dict:
    im = Image.open(src).convert("RGBA")
    if do_defringe:
        im = defringe_rgba(im)
    arr = np.asarray(im).copy()
    g05, arr = detect_bg_slivers(arr, min_area=min_sliver_area, clean=True)
    # Zero out fully transparent RGB
    arr[arr[..., 3] == 0, :3] = 0
    dst.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(arr, mode="RGBA").save(dst, format="PNG")
    return {
        "src": str(src),
        "dst": str(dst),
        "size": [arr.shape[1], arr.shape[0]],
        "slivers_removed": g05["sliver_count"],
    }


def split_disjoint_components(
    src: Path,
    out_paths: list[Path],
    min_area: int = 1200,
    axis: str = "x",
    merge_k: int | None = None,
) -> list[dict]:
    """Split a transparent layer containing N spatially disjoint limbs into N separate canvas-aligned RGBA PNGs,
    sorted left-to-right (axis='x') or top-to-bottom (axis='y')."""
    im = Image.open(src).convert("RGBA")
    arr = np.asarray(im)
    h, w, _ = arr.shape
    mask = (arr[..., 3] > 16).astype(np.uint8)
    # Slight dilation closes tiny 3-4px gaps on leg spikes belonging to the same leg
    dil = cv2.dilate(mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)), iterations=1)
    num, labels, stats, centroids = cv2.connectedComponentsWithStats(dil, connectivity=8)

    comps = []
    for cid in range(1, num):
        area = int(stats[cid, cv2.CC_STAT_AREA])
        if area >= min_area:
            cx, cy = float(centroids[cid][0]), float(centroids[cid][1])
            comps.append({"cid": cid, "area": area, "cx": cx, "cy": cy})

    k = merge_k or len(out_paths)
    if len(comps) < k:
        raise ValueError(f"{src.name}: expected at least {k} components (min_area={min_area}), found {len(comps)}: {comps}")

    # Keep top-k largest components (or cluster extras onto nearest primary component by centroid)
    comps.sort(key=lambda c: c["area"], reverse=True)
    primaries = comps[:k]
    extras = comps[k:]
    primaries.sort(key=lambda c: c["cx"] if axis == "x" else c["cy"])

    groups: list[list[int]] = [[p["cid"]] for p in primaries]
    for ex in extras:
        best_i = min(
            range(k),
            key=lambda i: math.hypot(ex["cx"] - primaries[i]["cx"], ex["cy"] - primaries[i]["cy"]),
        )
        groups[best_i].append(ex["cid"])

    results = []
    for out_p, cids, p in zip(out_paths, groups, primaries):
        keep = np.isin(labels, cids) & (arr[..., 3] > 0)
        part = np.zeros_like(arr)
        part[keep] = arr[keep]
        out_p.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(part, mode="RGBA").save(out_p, format="PNG")
        results.append({
            "file": str(out_p),
            "area_px": int(keep.sum()),
            "centroid": [round(p["cx"], 1), round(p["cy"], 1)],
        })
    return results


def alpha_bbox(arr: np.ndarray, threshold: int = 12) -> tuple[int, int, int, int]:
    ys, xs = np.nonzero(arr[..., 3] > threshold)
    if len(xs) == 0:
        return (0, 0, 1, 1)
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def estimate_pivot_from_overlap(
    parent_arr: np.ndarray | None,
    child_arr: np.ndarray,
    rule: dict,
    canvas_w: int,
    canvas_h: int,
) -> tuple[float, float, str]:
    """Determine hinge pivot (px, py) in full canvas coordinates."""
    mode = rule.get("pivot_mode", "overlap_centroid")
    if mode == "explicit_norm":
        nx, ny = rule["pivot_norm"]
        return (nx * canvas_w, ny * canvas_h, "explicit_norm")

    if mode == "circle_center":
        mask = (child_arr[..., 3] > 60).astype(np.uint8)
        pts = cv2.findNonZero(mask)
        if pts is not None and len(pts) >= 5:
            (cx, cy), _radius = cv2.minEnclosingCircle(pts)
            return (float(cx), float(cy), "circle_center")

    if mode == "overlap_centroid" and parent_arr is not None:
        ov = (parent_arr[..., 3] > 90) & (child_arr[..., 3] > 90)
        if int(ov.sum()) >= 40:
            ys, xs = np.nonzero(ov)
            # Optional bias toward a side (e.g. 'top', 'bottom', 'left', 'right')
            return (float(xs.mean()), float(ys.mean()), f"overlap_centroid({int(ov.sum())}px)")

        # Fallback: nearest pixels between parent and child masks
        pm = (parent_arr[..., 3] > 90).astype(np.uint8)
        cm = (child_arr[..., 3] > 90).astype(np.uint8)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31))
        near = (cv2.dilate(pm, kernel, iterations=1) > 0) & (cm > 0)
        if int(near.sum()) >= 20:
            ys, xs = np.nonzero(near)
            return (float(xs.mean()), float(ys.mean()), f"near_overlap({int(near.sum())}px)")

    # Fallback to child centroid
    ys, xs = np.nonzero(child_arr[..., 3] > 60)
    if len(xs) > 0:
        return (float(xs.mean()), float(ys.mean()), "child_centroid")
    return (canvas_w * 0.5, canvas_h * 0.5, "canvas_center")


def estimate_tip_point(
    child_arr: np.ndarray,
    pivot: tuple[float, float],
    rule: dict,
    canvas_w: int,
    canvas_h: int,
) -> tuple[float, float]:
    """Find the distal tip of a limb farthest from its proximal hinge pivot (for Bone2D visual length/angle)."""
    if "tip_norm" in rule:
        tx, ty = rule["tip_norm"]
        return (tx * canvas_w, ty * canvas_h)
    ys, xs = np.nonzero(child_arr[..., 3] > 80)
    if len(xs) == 0:
        return (pivot[0] + 80.0, pivot[1])
    # Subsample for speed
    step = max(1, len(xs) // 4000)
    xs_s = xs[::step].astype(np.float32)
    ys_s = ys[::step].astype(np.float32)
    d2 = (xs_s - pivot[0]) ** 2 + (ys_s - pivot[1]) ** 2
    idx = int(np.argmax(d2))
    # Pull tip back to 85% of max extent so bone stays visually inside the limb silhouette
    tx = pivot[0] + (float(xs_s[idx]) - pivot[0]) * 0.85
    ty = pivot[1] + (float(ys_s[idx]) - pivot[1]) * 0.85
    if math.hypot(tx - pivot[0], ty - pivot[1]) < 24.0:
        return (pivot[0] + 60.0, pivot[1])
    return (tx, ty)


def test_b01_joint_overlap(
    parent_arr: np.ndarray,
    child_arr: np.ndarray,
    pivot: tuple[float, float],
    angles_deg: tuple[float, ...] = (-45.0, -25.0, 25.0, 45.0),
    probe_radius: int = 14,
) -> dict:
    """Level 2 B01_joint_overlap QA gate:
    Rotate child limb around hinge pivot over parent layer and verify no seam/hole opens at the hinge."""
    h, w, _ = parent_arr.shape
    px, py = pivot
    # Crop a local ROI around the pivot for ultra-fast warping
    roi_r = max(260, int(max(h, w) * 0.25))
    x0 = max(0, int(px) - roi_r)
    y0 = max(0, int(py) - roi_r)
    x1 = min(w, int(px) + roi_r)
    y1 = min(h, int(py) + roi_r)

    p_alpha = parent_arr[y0:y1, x0:x1, 3]
    c_alpha = child_arr[y0:y1, x0:x1, 3]
    lpx, lpy = px - x0, py - y0
    rh, rw = p_alpha.shape

    yy, xx = np.ogrid[:rh, :rw]
    probe = ((xx - lpx) ** 2 + (yy - lpy) ** 2) <= (probe_radius ** 2)
    probe_px = max(1, int(probe.sum()))

    rest_overlap_px = int(((p_alpha > 90) & (c_alpha > 90)).sum())
    rest_union_cov = float(((np.maximum(p_alpha, c_alpha) > 120) & probe).sum()) / probe_px

    min_cov = 1.0
    worst_angle = 0.0
    for ang in angles_deg:
        M = cv2.getRotationMatrix2D((lpx, lpy), ang, 1.0)
        c_rot = cv2.warpAffine(c_alpha, M, (rw, rh), flags=cv2.INTER_LINEAR, borderValue=0)
        comb = np.maximum(p_alpha, c_rot)
        cov = float(((comb > 120) & probe).sum()) / probe_px
        if cov < min_cov:
            min_cov = cov
            worst_angle = ang

    # Pass if joint stays solid (or matches rest coverage if joint is an open iron chain ring!)
    passed = (min_cov >= 0.85) or (min_cov >= rest_union_cov * 0.90 and rest_overlap_px >= 250)
    return {
        "pass": bool(passed),
        "rest_overlap_px": rest_overlap_px,
        "rest_probe_cov": round(rest_union_cov, 3),
        "min_rot_probe_cov": round(min_cov, 3),
        "worst_angle_deg": worst_angle,
    }


def render_b01_qa_sheet(
    base_canvas: Image.Image,
    bones: list[dict],
    b01_results: dict[str, dict],
    out_path: Path,
) -> None:
    """Render visual skeleton + hinge pivot + B01 gate diagnostic overlay."""
    w, h = base_canvas.size
    scale = min(1.0, 1400.0 / max(w, 1))
    scaled_width, scaled_height = int(round(w * scale)), int(round(h * scale))
    chk = make_checkerboard(scaled_width, scaled_height, cell=14)
    fg = base_canvas.resize((scaled_width, scaled_height), Image.LANCZOS)
    vis = Image.alpha_composite(chk, fg).convert("RGB")
    draw = ImageDraw.Draw(vis)

    bone_map = {b["id"]: b for b in bones}
    for b in bones:
        px, py = b["pivot_canvas"][0] * scale, b["pivot_canvas"][1] * scale
        tx, ty = b["tip_canvas"][0] * scale, b["tip_canvas"][1] * scale
        pid = b.get("parent", "")
        if pid and pid in bone_map:
            ppx, ppy = bone_map[pid]["pivot_canvas"][0] * scale, bone_map[pid]["pivot_canvas"][1] * scale
            draw.line([(ppx, ppy), (px, py)], fill=(90, 180, 255), width=2)

        qa = b01_results.get(b["id"])
        col = (80, 245, 145) if (qa is None or qa["pass"]) else (255, 85, 85)
        draw.line([(px, py), (tx, ty)], fill=col, width=4)
        r = 7
        draw.ellipse([px - r, py - r, px + r, py + r], fill=(255, 220, 60), outline=(15, 20, 30), width=2)
        tag = b["id"]
        if qa is not None:
            tag += f" ({int(qa['min_rot_probe_cov'] * 100)}%)"
        draw.text((px + 10, py - 14), tag, fill=(255, 255, 255))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    vis.save(out_path, format="PNG")


def pack_skeleton(task_dir: Path, blueprint_path: Path, pad: int = 8) -> dict:
    bp = json.loads(blueprint_path.read_text(encoding="utf-8-sig"))
    layers_dir = task_dir / "layers"
    export_dir = task_dir / "export"
    parts_dir = export_dir / "parts"
    parts_dir.mkdir(parents=True, exist_ok=True)
    qa_dir = task_dir / "qa"
    qa_dir.mkdir(parents=True, exist_ok=True)

    orig_im = Image.open(task_dir / "original_clean.png").convert("RGBA")
    canvas_w, canvas_h = orig_im.size

    # Load all part RGBA arrays
    part_arrays: dict[str, np.ndarray] = {}
    for pdef in bp["parts"]:
        fpath = layers_dir / pdef["source_file"]
        im = Image.open(fpath).convert("RGBA")
        if im.size != (canvas_w, canvas_h):
            im = im.resize((canvas_w, canvas_h), Image.LANCZOS)
        part_arrays[pdef["id"]] = np.asarray(im)

    # Ground line = lowest opaque pixel across the full character
    all_ys, all_xs = np.nonzero(np.asarray(orig_im)[..., 3] > 20)
    ground_y = float(all_ys.max()) if len(all_ys) else float(canvas_h - 10)
    root_x = float(np.median(all_xs)) if len(all_xs) else canvas_w * 0.5
    if "root_norm" in bp:
        root_x = bp["root_norm"][0] * canvas_w
        ground_y = bp["root_norm"][1] * canvas_h

    # Compute bone pivots & tips in canvas coordinates
    bone_by_id: dict[str, dict] = {}
    bones_out: list[dict] = []
    b01_results: dict[str, dict] = {}

    for bdef in bp["bones"]:
        bid = bdef["id"]
        parent_id = bdef.get("parent", "")
        part_id = bdef.get("part_id", "")
        if bid == "Root":
            pivot = (root_x, ground_y)
            pivot_src = "ground_root"
            tip = (root_x, ground_y - 100.0)
        else:
            child_arr = part_arrays.get(part_id)
            parent_part_id = bdef.get("pivot_parent_part") or (bone_by_id[parent_id].get("part_id", "") if parent_id in bone_by_id else "")
            parent_arr = part_arrays.get(parent_part_id)
            if child_arr is not None:
                px, py, pivot_src = estimate_pivot_from_overlap(parent_arr, child_arr, bdef, canvas_w, canvas_h)
                # Optional small pixel nudge from blueprint
                nudge = bdef.get("pivot_nudge_px", [0, 0])
                pivot = (px + float(nudge[0]), py + float(nudge[1]))
                tip = estimate_tip_point(child_arr, pivot, bdef, canvas_w, canvas_h)
            else:
                nx, ny = bdef.get("pivot_norm", [0.5, 0.5])
                pivot = (nx * canvas_w, ny * canvas_h)
                pivot_src = "explicit_norm"
                tip = (pivot[0], pivot[1] - 80.0)

            # Run Level 2 B01 joint overlap QA if both parent & child part images exist and not excluded
            if parent_arr is not None and child_arr is not None and not bdef.get("skip_b01", False):
                b01_results[bid] = test_b01_joint_overlap(
                    parent_arr,
                    child_arr,
                    pivot,
                    angles_deg=tuple(bdef.get("b01_angles", [-45.0, -25.0, 25.0, 45.0])),
                )

        dx = tip[0] - pivot[0]
        dy = tip[1] - pivot[1]
        length = max(16.0, float(math.hypot(dx, dy)))
        rest_angle_deg = float(math.degrees(math.atan2(dy, dx)))

        if parent_id and parent_id in bone_by_id:
            pp = bone_by_id[parent_id]["pivot_canvas"]
            local_pos = [round(pivot[0] - pp[0], 2), round(pivot[1] - pp[1], 2)]
        else:
            local_pos = [0.0, 0.0]

        local_rot_deg = float(bdef.get("local_rot_deg", 0.0))
        local_scale = [float(bdef.get("local_scale", [1.0, 1.0])[0]), float(bdef.get("local_scale", [1.0, 1.0])[1])]

        entry = {
            "id": bid,
            "parent": parent_id,
            "part_id": part_id,
            "pivot_canvas": [round(pivot[0], 2), round(pivot[1], 2)],
            "pivot_in_root": [round(pivot[0] - root_x, 2), round(pivot[1] - ground_y, 2)],
            "tip_canvas": [round(tip[0], 2), round(tip[1], 2)],
            "local_pos": local_pos,
            "local_rot_deg": round(local_rot_deg, 3),
            "local_scale": [round(local_scale[0], 4), round(local_scale[1], 4)],
            "length": round(length, 2),
            "rest_angle_deg": round(rest_angle_deg, 2),
            "pivot_source": pivot_src,
        }
        bone_by_id[bid] = entry
        bones_out.append(entry)

    # Tight-crop each part PNG with padding and emit exact root-relative coordinates
    parts_out: list[dict] = []
    comp = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
    for pdef in sorted(bp["parts"], key=lambda x: x["z_index"]):
        pid = pdef["id"]
        arr = part_arrays[pid]
        comp = Image.alpha_composite(comp, Image.fromarray(arr, mode="RGBA"))
        x0, y0, x1, y1 = alpha_bbox(arr)
        x0 = max(0, x0 - pad)
        y0 = max(0, y0 - pad)
        x1 = min(canvas_w, x1 + pad)
        y1 = min(canvas_h, y1 + pad)

        crop = arr[y0:y1, x0:x1]
        out_name = f"{pid}.png"
        Image.fromarray(crop, mode="RGBA").save(parts_dir / out_name, format="PNG")

        parts_out.append({
            "id": pid,
            "bone_id": pdef["bone_id"],
            "file": f"parts/{out_name}",
            "z_index": int(pdef["z_index"]),
            "bounds_canvas": [x0, y0, x1 - x0, y1 - y0],
            "bounds_in_root": [round(x0 - root_x, 2), round(y0 - ground_y, 2), x1 - x0, y1 - y0],
        })

    # Render visual B01 skeleton QA sheet
    b01_sheet = qa_dir / "b01_joint_overlap.png"
    render_b01_qa_sheet(comp, bones_out, b01_results, b01_sheet)

    b01_all_pass = all(v["pass"] for v in b01_results.values())
    spec = {
        "schema": "l2d_skeleton/1.0",
        "asset_id": bp.get("asset_id", task_dir.name),
        "canvas_size": [canvas_w, canvas_h],
        "root_canvas": [round(root_x, 2), round(ground_y, 2)],
        "default_scale": float(bp.get("default_scale", 0.42)),
        "bones": bones_out,
        "parts": parts_out,
        "b01_joint_overlap": {
            "pass": b01_all_pass,
            "joints": b01_results,
            "qa_sheet": str(b01_sheet),
        },
    }
    spec_path = export_dir / "skeleton_spec.json"
    spec_path.write_text(json.dumps(spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {
        "skeleton_spec": str(spec_path),
        "bone_count": len(bones_out),
        "part_count": len(parts_out),
        "b01_pass": b01_all_pass,
        "b01_qa_sheet": str(b01_sheet),
        "b01_joints": b01_results,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Recipe B 2D skeletal rig preparation and packaging tools.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_clean = sub.add_parser("clean", help="Defringe and remove tiny debris from a layer PNG")
    p_clean.add_argument("--src", required=True)
    p_clean.add_argument("--dst", required=True)
    p_clean.add_argument("--no-defringe", action="store_true")

    p_split = sub.add_parser("split", help="Split spatially disjoint multi-limb layer into N separate PNGs")
    p_split.add_argument("--src", required=True)
    p_split.add_argument("--outs", nargs="+", required=True)
    p_split.add_argument("--min-area", type=int, default=1200)
    p_split.add_argument("--axis", choices=["x", "y"], default="x")

    p_pack = sub.add_parser("pack", help="Pack parts, run B01 joint overlap check, emit export/skeleton_spec.json")
    p_pack.add_argument("--task-dir", required=True)
    p_pack.add_argument("--blueprint", required=True)
    p_pack.add_argument("--pad", type=int, default=8)

    args = parser.parse_args()
    if args.cmd == "clean":
        res = clean_rgba_layer(Path(args.src), Path(args.dst), do_defringe=not args.no_defringe)
    elif args.cmd == "split":
        res = split_disjoint_components(
            Path(args.src), [Path(p) for p in args.outs], min_area=args.min_area, axis=args.axis
        )
    else:
        res = pack_skeleton(Path(args.task_dir).resolve(), Path(args.blueprint).resolve(), pad=args.pad)
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
