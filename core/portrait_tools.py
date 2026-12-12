#!/usr/bin/env python3
"""Recipe A portrait pipeline helpers:
1. crop-head: compute tight square Head & Face crops from Stage 0 part_seg.png + original + clay
2. paste-crop: project a high-res zoomed crop layer back onto full 2K master canvas coordinates
3. split-lr: split a spatially disjoint paired facial layer (eyes/brows/earrings) into *_R and *_L
4. pack-rig: tight-crop (+8px pad) all layers into export/parts/ and emit Godot LivePortrait2D rig.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

if __package__:
    from .portrait_hd import native_crop, save_layer, split_native, valid_hd_size
else:
    from portrait_hd import native_crop, save_layer, split_native, valid_hd_size


def parse_color_mask(rgb: np.ndarray, target: tuple[int, int, int], tol: int = 58) -> np.ndarray:
    diff = np.abs(rgb.astype(np.int16) - np.array(target, dtype=np.int16)[None, None, :])
    return (diff.max(axis=-1) <= tol).astype(np.uint8)


def largest_component_bbox(mask: np.ndarray, y_max: int | None = None) -> tuple[int, int, int, int] | None:
    m = mask.copy()
    if y_max is not None:
        m[y_max:, :] = 0
    num, _, stats, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
    if num <= 1:
        return None
    best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    if int(stats[best, cv2.CC_STAT_AREA]) < 80:
        return None
    x = int(stats[best, cv2.CC_STAT_LEFT])
    y = int(stats[best, cv2.CC_STAT_TOP])
    w = int(stats[best, cv2.CC_STAT_WIDTH])
    h = int(stats[best, cv2.CC_STAT_HEIGHT])
    return (x, y, x + w, y + h)


def make_square_crop(x1: int, y1: int, x2: int, y2: int, W: int, H: int, pad_ratio: float = 0.35) -> list[int]:
    bw, bh = x2 - x1, y2 - y1
    cx, cy = (x1 + x2) * 0.5, (y1 + y2) * 0.5
    side = int(round(max(bw, bh) * (1.0 + pad_ratio * 2.0)))
    side = max(256, min(side, min(W, H)))
    sx1 = int(round(cx - side * 0.5))
    sy1 = int(round(cy - side * 0.5))
    sx1 = max(0, min(sx1, W - side))
    sy1 = max(0, min(sy1, H - side))
    return [sx1, sy1, sx1 + side, sy1 + side]


def cmd_crop_head(task_dir: Path, pad_ratio: float = 0.38) -> dict:
    orig = Image.open(task_dir / "original_clean.png").convert("RGBA")
    W, H = orig.size
    seg_path = task_dir / "stage0" / "part_seg.png"
    clay_path = task_dir / "stage0" / "clay.png"

    if seg_path.is_file():
        seg = Image.open(seg_path).convert("RGB").resize((W, H), Image.NEAREST)
        seg_arr = np.asarray(seg)
        top_band = int(H * 0.36)
        # Warm Peach (#FFCC99) face + Bright Cyan (#00EEFF) front hair + Yellow (#FFEE00) headwear + Red (#FF2222) earrings
        face_m = parse_color_mask(seg_arr, (255, 204, 153), tol=42)
        front_hair_m = parse_color_mask(seg_arr, (0, 238, 255), tol=52)
        headwear_m = parse_color_mask(seg_arr, (255, 238, 0), tol=52)
        head_union = np.clip(face_m + front_hair_m + headwear_m, 0, 1)
        face_bbox = largest_component_bbox(face_m, y_max=top_band)
        head_bbox = largest_component_bbox(head_union, y_max=top_band)
    else:
        face_bbox = None
        head_bbox = None

    # Fallback heuristic from top alpha silhouette if seg missed face
    if head_bbox is None:
        arr = np.asarray(orig)
        ys, xs = np.where(arr[..., 3] > 20)
        top_y = int(ys.min())
        fg_h = int(ys.max() - top_y)
        cx = int(np.median(xs[ys < top_y + int(fg_h * 0.25)]))
        half = int(fg_h * 0.16)
        head_bbox = (max(0, cx - half), max(0, top_y), min(W, cx + half), min(H, top_y + int(fg_h * 0.26)))
    if face_bbox is None:
        hx1, hy1, hx2, hy2 = head_bbox
        face_bbox = (
            hx1 + int((hx2 - hx1) * 0.22),
            hy1 + int((hy2 - hy1) * 0.25),
            hx2 - int((hx2 - hx1) * 0.22),
            hy2 - int((hy2 - hy1) * 0.15),
        )

    head_box = make_square_crop(*head_bbox, W, H, pad_ratio=pad_ratio)
    face_box = make_square_crop(*face_bbox, W, H, pad_ratio=0.52)

    crops_dir = task_dir / "raw_crops"
    crops_dir.mkdir(parents=True, exist_ok=True)
    orig.crop(tuple(head_box)).save(crops_dir / "ref_head_orig.png", format="PNG")
    orig.crop(tuple(face_box)).save(crops_dir / "ref_face_orig.png", format="PNG")

    if clay_path.is_file():
        clay = Image.open(clay_path).convert("RGB").resize((W, H), Image.LANCZOS)
        clay.crop(tuple(head_box)).save(crops_dir / "ref_head_clay.png", format="PNG")
        clay.crop(tuple(face_box)).save(crops_dir / "ref_face_clay.png", format="PNG")
    if seg_path.is_file():
        seg = Image.open(seg_path).convert("RGB").resize((W, H), Image.NEAREST)
        seg.crop(tuple(head_box)).save(crops_dir / "ref_head_seg.png", format="PNG")
        seg.crop(tuple(face_box)).save(crops_dir / "ref_face_seg.png", format="PNG")

    fx1, fy1, fx2, fy2 = face_bbox
    crop_meta = {
        "canvas": [W, H],
        "face_bbox": list(face_bbox),
        "face_center_x": round((fx1 + fx2) * 0.5, 2),
        "face_center_y": round((fy1 + fy2) * 0.5, 2),
        "head_bbox": list(head_bbox),
        "head_box": head_box,
        "face_box": face_box,
    }
    (crops_dir / "crop_meta.json").write_text(json.dumps(crop_meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return crop_meta


def cmd_paste_crop(task_dir: Path, crop_img: Path, box_key: str, out_file: Path,
                   split_lr: tuple[str, str] | None = None, *, preserve_hd: bool = False) -> dict:
    meta = json.loads((task_dir / "raw_crops" / "crop_meta.json").read_text(encoding="utf-8-sig"))
    W, H = meta["canvas"]
    x1, y1, x2, y2 = meta[box_key]
    bw, bh = x2 - x1, y2 - y1

    with Image.open(crop_img) as image:
        src = image.convert("RGBA")
    native = src if preserve_hd and valid_hd_size(src.size, (bw, bh)) else None
    if src.size != (bw, bh):
        src = src.resize((bw, bh), Image.LANCZOS)

    full = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    full.paste(src, (x1, y1))

    if split_lr is None:
        save_layer(out_file, full, native, meta[box_key])
        return {"saved": [str(out_file)], "canvas": [W, H], "box": [x1, y1, x2, y2]}

    # Split spatially disjoint Left / Right pairs around face_center_x (or bimodal x centroid gap)
    arr = np.asarray(full)
    alpha = arr[..., 3] > 16
    num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(alpha.astype(np.uint8), connectivity=8)
    mid_x = float(meta["face_center_x"])

    # Filter out tiny noise (< 8 px), then classify each component strictly by centroid x vs mid_x
    # Note: viewer's LEFT is character's RIGHT (_R), viewer's RIGHT is character's LEFT (_L).
    right_arr = np.zeros_like(arr)
    left_arr = np.zeros_like(arr)
    valid_xs = []
    for cid in range(1, num_labels):
        if stats[cid, cv2.CC_STAT_AREA] >= 10:
            valid_xs.append(float(centroids[cid][0]))
    if len(valid_xs) >= 2:
        # Use midpoint between leftmost and rightmost major clusters if close to face_center_x
        est_mid = (min(valid_xs) + max(valid_xs)) * 0.5
        if abs(est_mid - mid_x) < bw * 0.25:
            mid_x = est_mid

    for cid in range(1, num_labels):
        if stats[cid, cv2.CC_STAT_AREA] < 8:
            continue
        cx = float(centroids[cid][0])
        comp_mask = labels == cid
        if cx < mid_x:
            right_arr[comp_mask] = arr[comp_mask]
        else:
            left_arr[comp_mask] = arr[comp_mask]

    out_r = out_file.parent / split_lr[0]
    out_l = out_file.parent / split_lr[1]
    right_hd, left_hd = (None, None)
    if native is not None:
        right_hd, left_hd = split_native(native, right_arr[y1:y2, x1:x2, 3],
                                        left_arr[y1:y2, x1:x2, 3], mid_x - x1)
    save_layer(out_r, Image.fromarray(right_arr), right_hd, meta[box_key])
    save_layer(out_l, Image.fromarray(left_arr), left_hd, meta[box_key])
    return {
        "saved": [str(out_r), str(out_l)],
        "mid_x": round(mid_x, 2),
        "r_px": int((right_arr[..., 3] > 16).sum()),
        "l_px": int((left_arr[..., 3] > 16).sum()),
    }


def tight_crop_save_with_variants(src_path: Path, variant_paths: dict[str, Path], dst_dir: Path, part_id: str, pad: int = 8) -> dict:
    """Compute union alpha bbox across base part + all variants so open mouth / closed eyes never clip."""
    im = Image.open(src_path).convert("RGBA")
    W, H = im.size
    arr = np.asarray(im)
    union_mask = arr[..., 3] > 6

    v_imgs: dict[str, Image.Image] = {}
    for vk, vp in variant_paths.items():
        if vp.is_file():
            vim = Image.open(vp).convert("RGBA")
            if vim.size != (W, H):
                vim = vim.resize((W, H), Image.LANCZOS)
            v_imgs[vk] = vim
            union_mask |= (np.asarray(vim)[..., 3] > 6)

    ys, xs = np.where(union_mask)
    if len(xs) == 0:
        x1, y1, x2, y2 = 0, 0, min(32, W), min(32, H)
        cx, cy = W * 0.5, H * 0.5
        top_y = y1
    else:
        x1 = max(0, int(xs.min()) - pad)
        y1 = max(0, int(ys.min()) - pad)
        x2 = min(W, int(xs.max()) + 1 + pad)
        y2 = min(H, int(ys.max()) + 1 + pad)
        # Base image centroid & upper-lip top_y for clean pivot
        bys, bxs = np.where(arr[..., 3] > 16)
        if len(bxs) > 0:
            cx, cy = float(bxs.mean()), float(bys.mean())
            top_y = float(np.percentile(bys, 15))
        else:
            cx, cy = float(xs.mean()), float(ys.mean())
            top_y = float(ys.min())

    dst_dir.mkdir(parents=True, exist_ok=True)
    out_name = f"{part_id}.png"
    im.crop((x1, y1, x2, y2)).save(dst_dir / out_name, format="PNG")
    variants_out = {}
    for vk, vim in v_imgs.items():
        vout = f"{part_id}_{vk}.png"
        vim.crop((x1, y1, x2, y2)).save(dst_dir / vout, format="PNG")
        variants_out[vk] = f"parts/{vout}"

    return {
        "file": f"parts/{out_name}",
        "bounds": [x1, y1, x2 - x1, y2 - y1],
        "centroid": [round(cx, 1), round(cy, 1)],
        "upper_anchor": [round(cx, 1), round(top_y, 1)],
        "variants": variants_out,
    }


def cmd_pack_rig(task_dir: Path, rig_blueprint_path: Path, *, preserve_hd: bool = False) -> dict:
    bp = json.loads(rig_blueprint_path.read_text(encoding="utf-8-sig"))
    preserve_hd = preserve_hd or bp.get("preserve_hd") is True
    orig = Image.open(task_dir / "original_clean.png").convert("RGBA")
    W, H = orig.size
    layers_dir = task_dir / "layers"
    export_dir = task_dir / "export"
    parts_dir = export_dir / "parts"
    parts_dir.mkdir(parents=True, exist_ok=True)

    packed_parts = []
    hd_textures = {}
    part_lookup: dict[str, dict] = {}
    for p in bp["parts"]:
        src = layers_dir / p["source_file"]
        if not src.is_file():
            if p.get("optional", False):
                continue
            raise FileNotFoundError(f"Missing required layer: {src}")
        vpaths = {vk: (layers_dir / vf) for vk, vf in p.get("variants", {}).items()}
        crop_info = tight_crop_save_with_variants(src, vpaths, parts_dir, p["id"], pad=8)

        bx, by, bw, bh = crop_info["bounds"]
        piv_mode = p.get("pivot_mode", "center")
        if piv_mode == "upper_lip":
            piv = crop_info["upper_anchor"]
        elif piv_mode == "top_center":
            piv = [round(bx + bw * 0.5, 1), round(by + bh * 0.12, 1)]
        elif piv_mode == "bottom_center":
            piv = [round(bx + bw * 0.5, 1), round(by + bh * 0.88, 1)]
        elif piv_mode == "top_right":
            piv = [round(bx + bw * 0.85, 1), round(by + bh * 0.15, 1)]
        elif piv_mode == "top_left":
            piv = [round(bx + bw * 0.15, 1), round(by + bh * 0.15, 1)]
        else:
            piv = crop_info["centroid"]

        entry = {
            "id": p["id"],
            "file": crop_info["file"],
            "z_index": p["z_index"],
            "group": p["group"],
            "parent": p.get("parent", "body"),
            "bounds": crop_info["bounds"],
            "pivot": piv,
            "mesh": p.get("mesh", [6, 6]),
            "parallax": p.get("parallax", [0.0, 0.0]),
            "clip_to": p.get("clip_to", ""),
            "clip_children": bool(p.get("clip_children", False)),
            "anime_overlay_alpha": float(p.get("anime_overlay_alpha", 0.0)),
            "lip_tilt_deg": float(p.get("lip_tilt_deg", 0.0)),
            "cast_shadow_on": p.get("cast_shadow_on", ""),
            "variants": crop_info["variants"],
        }
        if preserve_hd:
            # Keep every baseline file in place for Godot and topology generation.
            # A variant may have a different resolution or no native crop at all.
            for key, layer in [(None, src), *vpaths.items()]:
                if key is not None and key not in entry["variants"]:
                    continue
                native = native_crop(layer, entry["bounds"])
                if native is None:
                    continue
                baseline = entry["file"] if key is None else entry["variants"][key]
                rel = "parts/hd/" + Path(baseline).name
                (parts_dir / "hd").mkdir(exist_ok=True)
                native.save(export_dir / rel, format="PNG")
                hd_textures[rel] = list(native.size)
                if key is None:
                    entry["hd_file"] = rel
                else:
                    entry.setdefault("hd_variants", {})[key] = rel
        packed_parts.append(entry)
        part_lookup[p["id"]] = entry

    # Derive canonical anchors from face_base & body_torso bounds
    fb = part_lookup.get("face_base", {}).get("bounds", [int(W * 0.38), int(H * 0.05), int(W * 0.24), int(H * 0.14)])
    tb = part_lookup.get("body_torso", {}).get("bounds", [int(W * 0.2), int(H * 0.16), int(W * 0.6), int(H * 0.8)])
    head_pivot = [round(fb[0] + fb[2] * 0.5, 1), round(fb[1] + fb[3] * 0.92, 1)]
    neck_pivot = [round(fb[0] + fb[2] * 0.5, 1), round(fb[1] + fb[3] * 1.18, 1)]
    body_pivot = [round(tb[0] + tb[2] * 0.5, 1), round(tb[1] + tb[3] * 0.72, 1)]

    rig = {
        "schema": "l2d_rig/1.0",
        "character_id": bp["character_id"],
        "label": bp.get("label", bp["character_id"]),
        "recipe": "recipe_a_portrait",
        "canvas": [W, H],
        "framing": bp.get("framing", {
            "full_body": {"zoom": 1.0, "focus": [0.5, 0.5]},
            "dialogue_bust": {"zoom": 2.15, "focus": [0.5, 0.24]},
        }),
        "anchors": {
            "body_pivot": body_pivot,
            "neck_pivot": neck_pivot,
            "head_pivot": head_pivot,
        },
        "character_overrides": bp.get("character_overrides", {}),
        "parts": packed_parts,
        "physics": bp.get("physics", []),
        "expressions": bp.get("expressions", {}),
    }
    rig_path = export_dir / "rig.json"
    rig_path.write_text(json.dumps(rig, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    result = {"rig_json": str(rig_path), "parts_count": len(packed_parts), "anchors": rig["anchors"]}
    if preserve_hd:
        result["hd_textures"] = hd_textures
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Recipe A portrait crop/paste/split/pack utilities.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p1 = sub.add_parser("crop-head")
    p1.add_argument("--task-dir", required=True)
    p1.add_argument("--pad-ratio", type=float, default=0.38)

    p2 = sub.add_parser("paste-crop")
    p2.add_argument("--task-dir", required=True)
    p2.add_argument("--crop-img", required=True)
    p2.add_argument("--box-key", choices=["head_box", "face_box"], required=True)
    p2.add_argument("--out", required=True)
    p2.add_argument("--split-lr", nargs=2, default=None, help="Two filenames: right_file left_file")
    p2.add_argument("--preserve-hd", action="store_true", help="Keep real higher-density crops beside the 1x layers")

    p3 = sub.add_parser("pack-rig")
    p3.add_argument("--task-dir", required=True)
    p3.add_argument("--blueprint", required=True)
    p3.add_argument("--preserve-hd", action="store_true", help="Add matched native crops as hd_file / hd_variants")

    args = parser.parse_args()
    if args.cmd == "crop-head":
        res = cmd_crop_head(Path(args.task_dir).resolve(), pad_ratio=args.pad_ratio)
    elif args.cmd == "paste-crop":
        res = cmd_paste_crop(
            Path(args.task_dir).resolve(),
            Path(args.crop_img).resolve(),
            args.box_key,
            Path(args.out).resolve(),
            split_lr=tuple(args.split_lr) if args.split_lr else None,
            preserve_hd=args.preserve_hd,
        )
    else:
        res = cmd_pack_rig(Path(args.task_dir).resolve(), Path(args.blueprint).resolve(), preserve_hd=args.preserve_hd)
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
