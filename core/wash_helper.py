#!/usr/bin/env python3
"""Step 0 GPT-image wash helper: generate wash prompt, build 1:1 comparison sheet, and promote master."""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

from PIL import Image, ImageDraw
import cv2
import numpy as np


WASH_PRESETS = {
    "cg_warm": (
        "High-fidelity 2K digital remaster and cleanup of this exact anime sci-fi game CG illustration. "
        "Strictly preserve 100% of the original composition, camera angle, framing, horizon line, silhouettes, "
        "and exact placement of every subject and detail—do not crop, zoom, pan, shift, add, or remove any element. "
        "Completely eliminate all GPT digital grain, halftone stipple noise, muddy compression fuzz, and murky yellow-sepia haze, "
        "while preserving the intentional warm/cool dramatic lighting mood. "
        "Upgrade every surface to crisp, razor-clean 2K animated feature matte-painting and graphic-novel CG quality: "
        "sharp confident ink linework with zero mushiness, finely rendered materials and brushwork, silky smooth atmosphere, "
        "zero plastic 3D gloss, zero oversharpening halos, zero film grain."
    ),
    "portrait": (
        "High-fidelity 2K digital remaster and cleanup of this exact anime character portrait illustration. "
        "Strictly preserve 100% of the character's identity, exact pose, head angle, eye gaze, facial expression, "
        "outfit design, accessories, silhouette, and exact pixel coordinates—do not crop, zoom, shift, redesign, or re-age anything. "
        "Completely eliminate all GPT digital grain, halftone noise, muddy yellow cast, and soft blurry lineart. "
        "Restore clean natural skin tones and accurate white balance with crisp, clean anime cel-shaded/painterly linework, "
        "sharp hair strands, luminous crisp eyes, and refined fabric textures. Zero plastic gloss, zero oversharpening halos, zero noise."
    ),
    "creature": (
        "High-fidelity 2K digital remaster and cleanup of this exact sci-fi game creature/monster concept illustration. "
        "Strictly preserve 100% of the exact silhouette, proportions, limbs, armor plating, pose, and pixel coordinates—"
        "do not crop, zoom, shift, or redesign any anatomical feature. "
        "Completely eliminate all GPT digital grain, halftone noise, compression fuzz, and murky yellow haze. "
        "Upgrade all armor plates, joints, claws, mechanical vents, and organic textures to razor-sharp 2K game illustration quality "
        "with crisp ink contours and clean material separation. Zero noise, zero plastic sheen."
    ),
}


def defringe_rgba(im: Image.Image, alpha_opaque: int = 235) -> Image.Image:
    """Eliminate bright/white studio-backdrop premultiply halos on semi-transparent borders
    by pulling RGB color from the nearest opaque interior pixel while keeping alpha untouched."""
    arr = np.asarray(im.convert("RGBA")).copy()
    a = arr[..., 3]
    opaque = a >= alpha_opaque
    semi = (a > 0) & (~opaque)
    if not np.any(opaque) or not np.any(semi):
        return im.convert("RGBA")

    # Zero RGB where fully transparent to keep PNG clean
    arr[a == 0, :3] = 0

    # Nearest opaque pixel index via distance transform with Voronoi labels
    inv_opaque = (~opaque).astype(np.uint8)
    _, labels = cv2.distanceTransformWithLabels(
        inv_opaque, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
    )
    # OpenCV labels 1..N map to zero-pixels of inv_opaque (i.e. opaque pixels) in row-major order
    ys, xs = np.nonzero(opaque)
    semi_ys, semi_xs = np.nonzero(semi)
    lbl = labels[semi_ys, semi_xs] - 1
    valid = (lbl >= 0) & (lbl < len(ys))
    sy = semi_ys[valid]
    sx = semi_xs[valid]
    ny = ys[lbl[valid]]
    nx = xs[lbl[valid]]

    # Replace RGB only where semi-transparent pixel is brighter/paler than its nearest opaque interior
    # (or across all low-alpha edge pixels so dark outlines never show bright studio bleed)
    arr[sy, sx, :3] = arr[ny, nx, :3]
    return Image.fromarray(arr, mode="RGBA")


def build_compare_and_promote(
    task_dir: Path,
    washed_file: Path,
    flow_asset: str = "",
    promote: bool = False,
    defringe: bool = False,
) -> dict:
    orig_pre = task_dir / "original_pre_wash.png"
    clean_p = task_dir / "original_clean.png"
    base_orig = orig_pre if orig_pre.is_file() else clean_p

    orig_im = Image.open(base_orig).convert("RGBA")
    washed_im = Image.open(washed_file).convert("RGBA")
    if defringe:
        washed_im = defringe_rgba(washed_im)
    washed_master = task_dir / "washed_master.png"
    washed_im.save(washed_master, format="PNG")

    W, H = washed_im.size
    # Composite RGBA onto dark neutral backdrop for fair visual comparison (avoid exposing hidden alpha==0 RGB noise)
    bg_dark = Image.new("RGBA", (W, H), (24, 28, 38, 255))
    orig_up = Image.alpha_composite(bg_dark.copy(), orig_im.resize((W, H), Image.LANCZOS)).convert("RGB")
    washed_rgb = Image.alpha_composite(bg_dark.copy(), washed_im).convert("RGB")

    tw = 960
    th = max(200, int(round(tw * H / max(W, 1))))
    cw = min(460, W // 2)
    ch = min(460, H // 2)
    pad, hdr = 16, 36
    sheet = Image.new("RGB", (pad * 3 + tw * 2, pad * 3 + hdr * 2 + th + ch), (14, 17, 26))
    draw = ImageDraw.Draw(sheet)

    sheet.paste(orig_up.resize((tw, th), Image.LANCZOS), (pad, pad + hdr))
    draw.text((pad + 6, pad + 10), f"Original ({orig_im.size[0]}x{orig_im.size[1]})", fill=(235, 242, 255))
    sheet.paste(washed_rgb.resize((tw, th), Image.LANCZOS), (pad * 2 + tw, pad + hdr))
    draw.text((pad * 2 + tw + 6, pad + 10), f"Washed NB3 ({W}x{H})", fill=(120, 245, 165))

    # Two representative 1:1 native crops: center-left & lower-right/center-right
    crops = [
        (max(0, int(W * 0.35)), max(0, int(H * 0.30)), "Center 1:1"),
        (max(0, min(W - cw, int(W * 0.62))), max(0, min(H - ch, int(H * 0.55))), "Detail 1:1"),
    ]
    y0 = pad * 2 + hdr + th
    for idx, (x1, y1, label) in enumerate(crops):
        box = (x1, y1, x1 + cw, y1 + ch)
        bx = pad + idx * (cw + pad)
        sheet.paste(orig_up.crop(box), (bx, y0 + hdr))
        draw.text((bx + 4, y0 + 10), f"Orig {label}", fill=(235, 242, 255))
        wx = pad * 2 + tw + idx * (cw + pad)
        sheet.paste(washed_rgb.crop(box), (wx, y0 + hdr))
        draw.text((wx + 4, y0 + 10), f"Washed {label}", fill=(120, 245, 165))

    qa_dir = task_dir / "qa"
    qa_dir.mkdir(parents=True, exist_ok=True)
    compare_path = qa_dir / "wash_compare.png"
    sheet.save(compare_path, format="PNG")

    if promote:
        if not orig_pre.is_file():
            shutil.copy2(clean_p, orig_pre)
        shutil.copy2(washed_master, clean_p)
        meta_p = task_dir / "task_meta.json"
        if meta_p.is_file():
            meta = json.loads(meta_p.read_text(encoding="utf-8-sig"))
            meta["washed"] = True
            meta["pre_wash_size"] = list(orig_im.size)
            meta["clean_size"] = [W, H]
            if flow_asset:
                meta["flow_master_asset"] = flow_asset
            meta_p.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return {
        "washed_master": str(washed_master),
        "compare_sheet": str(compare_path),
        "orig_size": list(orig_im.size),
        "washed_size": [W, H],
        "promoted": promote,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Step 0 Nano Banana 3 wash prompt & comparison helper.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_prompt = sub.add_parser("prompt", help="Print a wash prompt preset")
    p_prompt.add_argument("--preset", choices=list(WASH_PRESETS.keys()), default="cg_warm")

    p_eval = sub.add_parser("compare", help="Create before/after wash_compare.png and optionally promote washed master")
    p_eval.add_argument("--task-dir", required=True)
    p_eval.add_argument("--washed", required=True)
    p_eval.add_argument("--flow-asset", default="")
    p_eval.add_argument("--promote", action="store_true")
    p_eval.add_argument("--defringe", action="store_true", help="Clean white studio fringe along semi-transparent edges")

    args = parser.parse_args()
    if args.cmd == "prompt":
        print(WASH_PRESETS[args.preset])
    else:
        res = build_compare_and_promote(
            Path(args.task_dir).expanduser().resolve(),
            Path(args.washed).expanduser().resolve(),
            flow_asset=args.flow_asset,
            promote=args.promote,
            defringe=args.defringe,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
