#!/usr/bin/env python3
"""Universal RGBA layer QA verifier (G01-G05) + composite/5x-diff sheet generator."""

from __future__ import annotations

import argparse
import json
import math
import re
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw


def natural_layer_key(path: Path) -> tuple[int, str]:
    m = re.search(r"(\d+)", path.stem)
    return (int(m.group(1)) if m else 999, path.name.lower())


def make_checkerboard(w: int, h: int, cell: int = 12) -> Image.Image:
    y, x = np.indices((h, w))
    b = ((x // cell) + (y // cell)) % 2
    dark = np.array([22, 26, 38], dtype=np.uint8)
    light = np.array([38, 44, 62], dtype=np.uint8)
    return Image.fromarray(np.where(b[..., None] == 0, dark, light), mode="RGB").convert("RGBA")


def detect_white_or_green_fringe(rgba: np.ndarray) -> dict:
    """Detect bright neutral halo or green chroma-spill along semi-transparent dark edges (G04)."""
    r = rgba[..., 0].astype(np.float32)
    g = rgba[..., 1].astype(np.float32)
    b = rgba[..., 2].astype(np.float32)
    a = rgba[..., 3]

    luma = 0.299 * r + 0.587 * g + 0.114 * b
    semi_edge = (a >= 12) & (a <= 220)
    dark_core = (a > 220) & (luma < 80.0)

    if int(semi_edge.sum()) == 0:
        return {"pass": True, "fringe_px": 0, "fringe_pct": 0.0, "green_spill_px": 0}

    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    near_dark = cv2.dilate(dark_core.astype(np.uint8), kernel, iterations=1) > 0

    chroma = np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)
    white_halo = semi_edge & near_dark & (luma > 190.0) & (chroma < 32.0)
    green_spill = semi_edge & ((g - np.maximum(r, b)) > 38.0) & (g > 110.0)

    edge_count = max(int((semi_edge & near_dark).sum()), 1)
    fringe_px = int(white_halo.sum())
    green_px = int(green_spill.sum())
    fringe_pct = round(fringe_px / edge_count * 100.0, 2)
    passed = (fringe_pct < 12.0) and (green_px < 40)
    return {
        "pass": passed,
        "fringe_px": fringe_px,
        "fringe_pct": fringe_pct,
        "green_spill_px": green_px,
    }


def detect_bg_slivers(rgba: np.ndarray, min_area: int = 12, clean: bool = False) -> tuple[dict, np.ndarray]:
    """Detect isolated tiny detached pixel debris (G05)."""
    alpha_mask = (rgba[..., 3] > 16).astype(np.uint8)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(alpha_mask, connectivity=8)
    if num_labels <= 2:
        return {"pass": True, "sliver_count": 0, "sliver_px": 0, "cleaned": False}, rgba

    areas = stats[1:, cv2.CC_STAT_AREA]
    max_area = int(areas.max()) if len(areas) else 0
    if max_area < 200:
        return {"pass": True, "sliver_count": 0, "sliver_px": 0, "cleaned": False}, rgba

    sliver_ids = []
    sliver_px = 0
    for cid in range(1, num_labels):
        area = int(stats[cid, cv2.CC_STAT_AREA])
        if area < min_area:
            sliver_ids.append(cid)
            sliver_px += area

    out = rgba
    if clean and sliver_ids:
        out = rgba.copy()
        remove_mask = np.isin(labels, sliver_ids)
        out[remove_mask] = 0

    return {
        "pass": len(sliver_ids) <= 8 and sliver_px <= 60,
        "sliver_count": len(sliver_ids),
        "sliver_px": sliver_px,
        "cleaned": bool(clean and sliver_ids),
    }, out


def inspect_single_image(path: Path, expect_transparent: bool = True, clean_slivers: bool = False) -> dict:
    im = Image.open(path)
    orig_mode = im.mode
    orig_size = list(im.size)
    has_alpha = orig_mode in ("RGBA", "LA")
    raw_arr = np.asarray(im)
    alpha0_pct = round(float((raw_arr[..., -1] == 0).mean() * 100.0), 2) if has_alpha else 0.0
    semi_pct = round(float(((raw_arr[..., -1] > 0) & (raw_arr[..., -1] < 255)).mean() * 100.0), 2) if has_alpha else 0.0

    rgba = im.convert("RGBA")
    rgba_arr = np.asarray(rgba)
    g01_pass = True if not expect_transparent else (has_alpha and alpha0_pct >= 1.0)
    g04 = detect_white_or_green_fringe(rgba_arr)
    g05, cleaned_arr = detect_bg_slivers(rgba_arr, clean=clean_slivers)

    if clean_slivers and g05["cleaned"]:
        Image.fromarray(cleaned_arr, mode="RGBA").save(path, format="PNG")
        rgba_arr = cleaned_arr

    warnings = []
    if not g01_pass:
        warnings.append("G01_true_rgba FAILED: non-transparent layer or missing true alpha==0 background")
    if not g04["pass"]:
        warnings.append(f"G04_white_fringe WARN: fringe={g04['fringe_pct']}%, green_spill_px={g04['green_spill_px']}")
    if not g05["pass"]:
        warnings.append(f"G05_bg_slivers WARN: {g05['sliver_count']} tiny detached slivers ({g05['sliver_px']} px)")

    return {
        "file": path.name,
        "path": str(path),
        "size": orig_size,
        "mode": orig_mode,
        "has_alpha": has_alpha,
        "alpha0_pct": alpha0_pct,
        "semi_alpha_pct": semi_pct,
        "gates": {
            "G01_true_rgba": g01_pass,
            "G04_white_fringe": g04,
            "G05_bg_slivers": g05,
        },
        "warnings": warnings,
        "ok": g01_pass and g04["pass"],
    }


def compute_rest_fidelity(orig_rgba: np.ndarray, comp_rgba: np.ndarray) -> tuple[dict, Image.Image]:
    """Compare original_clean vs recomposited layers and generate 5x amplified diff heatmap (G03)."""
    orig_f = orig_rgba.astype(np.float32)
    comp_f = comp_rgba.astype(np.float32)
    union = (orig_rgba[..., 3] > 16) | (comp_rgba[..., 3] > 16)
    if int(union.sum()) == 0:
        union = np.ones(orig_rgba.shape[:2], dtype=bool)

    rgb_diff = np.abs(orig_f[..., :3] - comp_f[..., :3])
    alpha_diff = np.abs(orig_f[..., 3:4] - comp_f[..., 3:4])
    mae_rgb = float(rgb_diff[union].mean())
    mae_alpha = float(alpha_diff[union].mean())
    mse = float(((orig_f[..., :3] - comp_f[..., :3])[union] ** 2).mean())
    psnr = 99.0 if mse < 1e-6 else round(10.0 * math.log10((255.0 ** 2) / mse), 2)

    # Build 5x amplified diff heatmap (zero out pure transparent exterior where union is False)
    err_mag = np.clip(rgb_diff.mean(axis=-1) * 5.0 + alpha_diff[..., 0] * 2.5, 0.0, 255.0)
    err_mag[~union] = 0.0
    heat_bgr = cv2.applyColorMap(err_mag.astype(np.uint8), cv2.COLORMAP_INFERNO)
    heat_rgb = cv2.cvtColor(heat_bgr, cv2.COLOR_BGR2RGB)

    # Build 3-panel visual diff sheet: Original | Re-Composited | 5x Diff Heatmap
    h, w, _ = orig_rgba.shape
    scale = min(1.0, 720.0 / max(h, 1))
    pw, ph = max(160, int(round(w * scale))), max(160, int(round(h * scale)))
    chk = make_checkerboard(pw, ph, cell=12)

    def to_panel(im_rgba: np.ndarray) -> Image.Image:
        thumb = Image.fromarray(im_rgba, mode="RGBA").resize((pw, ph), Image.LANCZOS)
        return Image.alpha_composite(chk.copy(), thumb).convert("RGB")

    p1 = to_panel(orig_rgba)
    p2 = to_panel(comp_rgba)
    p3 = Image.fromarray(heat_rgb, mode="RGB").resize((pw, ph), Image.LANCZOS)

    pad, hdr = 16, 42
    sheet = Image.new("RGB", (pad + 3 * (pw + pad), pad + hdr + ph + pad), (14, 17, 26))
    draw = ImageDraw.Draw(sheet)
    titles = [
        "Original Clean",
        f"Re-Composited (PSNR {psnr} dB)",
        f"5x Diff Heatmap (MAE RGB {mae_rgb:.1f})",
    ]
    for i, (panel, title) in enumerate(zip([p1, p2, p3], titles)):
        x = pad + i * (pw + pad)
        sheet.paste(panel, (x, pad + hdr))
        draw.rectangle([x - 1, pad + hdr - 1, x + pw, pad + hdr + ph], outline=(76, 92, 124), width=1)
        draw.text((x + 4, pad + 12), title, fill=(235, 242, 255))

    metrics = {
        "pass": mae_rgb <= 18.0 and psnr >= 22.0,
        "mae_rgb": round(mae_rgb, 2),
        "mae_alpha": round(mae_alpha, 2),
        "psnr_db": psnr,
    }
    return metrics, sheet


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify single RGBA image or full L2D task layers (G01-G05).")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--task-dir", help="Path to task directory containing original_clean.png and layers/")
    group.add_argument("--single", help="Inspect a single image")
    parser.add_argument("--all-transparent", action="store_true", help="Require layer 0 (L1) to also be transparent (for Recipe A/B)")
    parser.add_argument("--order", nargs="*", default=None, help="Explicit ordered filenames in layers/")
    parser.add_argument("--clean-slivers", action="store_true", help="Automatically erase tiny detached alpha debris (<12px)")
    args = parser.parse_args()

    if args.single:
        target = Path(args.single).expanduser().resolve()
        if not target.is_file():
            raise SystemExit(f"File not found: {target}")
        res = inspect_single_image(target, expect_transparent=True, clean_slivers=args.clean_slivers)
        print(json.dumps(res, ensure_ascii=False, indent=2))
        raise SystemExit(0 if res["ok"] else 1)

    task_dir = Path(args.task_dir).expanduser().resolve()
    layers_dir = task_dir / "layers"
    qa_dir = task_dir / "qa"
    qa_dir.mkdir(parents=True, exist_ok=True)

    exts = {".png", ".jpg", ".jpeg", ".webp"}
    blueprint_path = task_dir / "rig_blueprint.json"
    clip_sources = {}
    if blueprint_path.is_file():
        parts = sorted(json.loads(blueprint_path.read_text(encoding="utf-8-sig"))["parts"], key=lambda p: p["z_index"])
        sources = {p["id"]: p["source_file"] for p in parts}
        clip_sources = {p["source_file"]: sources[p["clip_to"]] for p in parts if p.get("clip_to")}
    if args.order:
        files = [layers_dir / name for name in args.order]
    elif blueprint_path.is_file():
        files = [layers_dir / p["source_file"] for p in parts if not p.get("optional") or (layers_dir / p["source_file"]).exists()]
    else:
        files = sorted([p for p in layers_dir.iterdir() if p.is_file() and p.suffix.lower() in exts], key=natural_layer_key)

    if not files:
        raise SystemExit(f"No layer image files found in {layers_dir}")

    orig_path = task_dir / "original_clean.png"
    orig_im = Image.open(orig_path).convert("RGBA") if orig_path.is_file() else None
    base_size = orig_im.size if orig_im is not None else Image.open(files[0]).size

    layer_reports = []
    imgs = []
    for idx, f in enumerate(files):
        expect_trans = True if args.all_transparent else (idx > 0)
        rep = inspect_single_image(f, expect_transparent=expect_trans, clean_slivers=args.clean_slivers)
        rep["path"] = "layers/" + f.name
        size_match = tuple(rep["size"]) == tuple(base_size)
        rep["gates"]["G02_canvas_align"] = size_match
        if not size_match:
            rep["warnings"].append(f"G02_canvas_align WARN: size {rep['size']} != base {list(base_size)}")
            rep["ok"] = False
        layer_reports.append(rep)

        rgba = Image.open(f).convert("RGBA")
        if rgba.size != base_size:
            rgba = rgba.resize(base_size, Image.LANCZOS)
        if f.name in clip_sources:
            parent = Image.open(layers_dir / clip_sources[f.name]).convert("RGBA")
            alpha = np.asarray(rgba.getchannel("A"), dtype=np.uint16)
            rgba.putalpha(Image.fromarray(((alpha * np.asarray(parent.getchannel("A")) + 127) // 255).astype(np.uint8)))
        imgs.append(rgba)

    comp = Image.new("RGBA", base_size, (0, 0, 0, 0))
    for layer in imgs:
        comp = Image.alpha_composite(comp, layer)
    recomp_path = qa_dir / "recomposited.png"
    comp.save(recomp_path, format="PNG")

    # Build layered contact sheet
    aspect = base_size[0] / max(base_size[1], 1)
    ch = 500
    cw = max(220, int(round(ch * aspect)))
    pad, hdr = 16, 40
    cols = len(imgs) + 1
    sheet = Image.new("RGB", (pad + cols * (cw + pad), pad + hdr + ch + pad), (12, 15, 24))
    draw = ImageDraw.Draw(sheet)
    chk = make_checkerboard(cw, ch, cell=12)

    for i, im in enumerate(imgs + [comp]):
        thumb = im.resize((cw, ch), Image.LANCZOS)
        show_chk = (i < len(imgs) and (args.all_transparent or i > 0)) or (i == len(imgs) and args.all_transparent)
        shown = Image.alpha_composite(chk.copy(), thumb).convert("RGB") if show_chk else thumb.convert("RGB")
        x = pad + i * (cw + pad)
        sheet.paste(shown, (x, pad + hdr))
        is_comp = i == len(imgs)
        border_col = (245, 200, 75) if is_comp else ((80, 200, 120) if layer_reports[i]["ok"] else (235, 85, 85))
        draw.rectangle([x - 2, pad + hdr - 2, x + cw + 1, pad + hdr + ch + 1], outline=border_col, width=2)
        title = "Re-Composited" if is_comp else f"{files[i].stem} ({layer_reports[i]['mode']})"
        draw.text((x + 4, pad + 12), title, fill=(235, 242, 255))

    sheet_path = qa_dir / "qa_layers_composite.png"
    sheet.save(sheet_path, format="PNG")

    g03 = None
    diff_path = None
    if orig_im is not None:
        g03, diff_sheet = compute_rest_fidelity(np.asarray(orig_im), np.asarray(comp))
        diff_path = qa_dir / "qa_diff_sheet.png"
        diff_sheet.save(diff_path, format="PNG")

    all_ok = all(r["ok"] for r in layer_reports) and (g03["pass"] if g03 is not None else True)
    summary = {
        "schema": "l2d_qa/1.0",
        "ok": all_ok,
        "base_size": list(base_size),
        "layer_count": len(layer_reports),
        "G03_rest_fidelity": g03,
        "layers": layer_reports,
        "artifacts": {
            "recomposited": recomp_path.relative_to(task_dir).as_posix(),
            "composite_sheet": sheet_path.relative_to(task_dir).as_posix(),
            "diff_sheet": diff_path.relative_to(task_dir).as_posix() if diff_path else None,
        },
    }
    report_path = qa_dir / "qa_report.json"
    report_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    raise SystemExit(0 if all_ok else 1)


if __name__ == "__main__":
    main()
